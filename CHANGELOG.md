# Changelog

Release notes for the repository. Each engine also keeps its own changelog in `docs/engines/<id>.md`;
`npm run fae -- engines` shows the current engine versions. Versions follow SemVer. The `package.json` version is the
newest numbered section below (`tests/version.test.ts`); "Unreleased" collects what came after it, and the change
that closes a stage part renames it to the next version and bumps `package.json` with it. "(unreleased)" on a
numbered section means it is not tagged; tags and releases are the owner's.

## Unreleased

### Locomotion 2.0.0 and the foot-contact check (P0 locomotion)

Stage III Part VI (global stage 4), [ADR-050](docs/production/adr/ADR-050-locomotion-plan.md). How it works, the measured
values and what changed in ARCHIVE 001–003 are in [docs/FOOT_CONTACT.md](docs/FOOT_CONTACT.md).

The plan:

- **One contact-space plan** (`src/engines/character/gait/`, `planShot`): root, footprints, contact windows, foot poses
  and pelvis of a character in a shot, a pure function of the spec and of the measured body. The Three.js runtime, the
  Cycles backend, the footstep audio, the camera that follows a character, the validator and the shot keys read the same
  plan. The feet no longer slide: the legs are drawn onto planned footprints, not blended from clips.
- **ARCHIVE 001–003 walk on locomotion 2.0.0.** Their specs, and what was approved of them, stay as they are; every shot has a new
  key. The films rendered before keep their old feet until they are rendered again. In the 15 shots with characters the soles of the
  boots drifted up to 419 mm, were up to 126 mm in the floor and 70 mm over it, and jumped in the three shots with walks; now drift,
  penetration, lift and IK error are 0.00 mm, with no jump and no lost lock.
- **Legacy locomotion 1.0.0 is removed.** No production used it any more, so the old walk solver, its controller, the leg motion of its
  clip, the list of pinned productions and the older geometry that the sets kept for them are gone. Keys, poses, messages and
  step sounds of all 14 committed specs are the same without it (60 shots, 1325 frames, 0 mm). A spec with an `animation` block, which
  chose a contact model that is gone too, is refused with a message that says to delete the block.
- **People walk on straight legs.** The planned knee never came under 20° and was bent by 29 to 34° as the foot landed: the
  figures walked half seated. Now the knee at every named moment of the stride, the pitch of the foot, the height of the pelvis,
  the speed of the knee and how suddenly it turns lie inside the range of 42 recorded walkers for all 15 figures, from the
  slowest to the fastest walk ([docs/KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md) says where they are at its edge). Slow
  walks take longer steps and fewer of them, as people do: at 0.6 m/s they shuffled (0.39 to 0.46 m a step; the walkers from
  0.46), and they stop without a long last step. Standing people are 11 to 13 mm taller and stand on knees of 10 to 11° (was
  22°). No figure walks slower than before; the fastest walk is 1.52 to 1.80 m/s (was 1.30 to 1.80). Both renderers draw the
  planned knees within 0.5°. Before a step in place, a kneel and a crouch the knee of the straight leg is not thrown forward in
  one frame: the heel takes 0.16 s to rise, and the hips leave the standing height more slowly.
- **Characters run.** `gait: "run"` on a walk action or on an entry of its `pace`, from the top of the walk to 3 m/s. A run starts and
  stops as a walk, changes its gait where people do, has a flight in every step, and its pelvis falls and springs by the forces of a
  run. Cadence, contact time and joint angles are fitted to published measurements
  ([FOOT_CONTACT.md, Runs](docs/FOOT_CONTACT.md#runs)). Before, the fastest legal speed was a brisk walk. Both renderers draw one plan
  and one upper body; the feet stay inside the owner's limits in both. A step of a run sounds as one contact, louder and shorter.
- **Steps.** A character walks up and down the tiers of the control centre, the steps of the observatory, the stairs of the research
  platform and the edges of the laboratory's and the biotech laboratory's platforms, one foot on each tread, inside the owner's limits
  in both renderers. Before, the swinging heel went 57 mm through the edge of the laboratory's platform, and later the validator
  refused every such walk. The ankles bend no further than people's (planted 48.3° in the first version, 28.3° now on the drawn
  identities; in the air 51.6° and 31.7°). A leg is lifted as far as the step asks for: at 1 m/s the thigh swings to 51° at most going
  down (69° in the first version, which looked like a march), and going up to 52° on one step of 120 mm and 63° on steps of 200 mm
  (65 to 71° on any step before), as people's does. Between 0.5 and 1.5 m/s and over all figures it is up
  to 55° going down and 65° going up, and an ankle bends by up to 37° and 31°
  ([FOOT_CONTACT.md, Steps](docs/FOOT_CONTACT.md#steps)).
- **Slopes.** A character can stand, walk, turn and kneel in the dunes of the station exterior, up to 8 degrees steep, in both
  renderers. The ground is one pure function of the shot's seed for the picture, the plan, the validator and the metrics, and every
  footprint lies in the plane of the ground under it. Before, the validator refused every place outside the pad. Props on open ground
  stand on it, along its slope.
- **A walk can change its speed on the way:** `pace: [{ from, speed }]` on a walk action, joined by ramps, without a stop. A tight
  corner slows a walk down only around itself, not the whole walk (1.2 m + 3 m with a 90° corner at 1.42 m/s: 7.7 s late before,
  2.8 s now). It starts with the steps of its first speed and stops with those of its last one: a walk that gets faster on its way
  kept its slow cadence and ended in a lunge (72 walks from 0.45 to 0.65 m/s to 0.7 to 0.9: the hips sank by up to 69 mm; now by 49 at most in 400 random
  ones of five footprints or more). A walk that the cut ends on its way keeps the speed it was given; it cruised up to 12 % faster to keep an arrival that
  nobody sees (ARCHIVE 001 S03, 003 S01).
- **A walk of any stretches stays even.** At a corner between a walk and a run the body jumped by up to 23 cm in one frame (67 of 384
  walks), and a first stretch too short for its own start held the whole walk to 2 to 26 cm/s for up to 24 s; both are gone. A walk that the
  longer steps of a slow walk would have refused (off the body's heading, with a stop at a corner, slowing down at its end, or before a kneel,
  crouch or sit that begins soon after it) takes the usual ones.
- **No speed of a walk is lost in silence.** A stretch of `pace` that has no room for its speed between two corners, or between a corner
  and an end of the walk, took the slower speed beside it without a word, or let a run go on into the stop. Now it takes the room that it
  lacks from a neighbour that is no slower and goes at the highest speed that is left, and `fae validate` warns with that speed when it is more
  than 15 % off.
- **A slow walk goes into a run without a lunge.** The run began at the heel strike nearest to the change of speed, up to
  half a step too early, and the last walking foot carried the body for up to 0.74 s with the hips 17 cm down; it begins at
  the first one after the change, and they go as far down as in the run itself (up to 12 cm at up to 2.7 m/s, 15 cm at 2.9).
  A run that has only just room for its two flights took them 16 cm down, and 19 round a corner: the walk before it takes one
  step more or less now where that makes the room, and in 570 such runs they go down by 14 cm at most, and by 14.5 in one
  that is itself so deep.
- **The feet answer the acting:** a recoil takes a balance step back and returns, a kneel puts the rear foot on its toes and
  the knee on the floor, a crouch raises the heels and keeps both ankles within 35°. The rear foot of a kneel stands so that the
  hips reach what the hands do on its other side as well.
- **Sitting down and getting up are planned.** A `sit` that began or ended inside a shot moved both feet by 0.40 to 0.43 m in
  one frame. Now both feet stay on their footprints, in both renderers, and a sit that cannot be planned is a validator error
  that names the fix (for one too soon after a look to the side: the first start that works). Every sit has one way that it
  faces, and one that would be more than 28° off it is refused, with the action at fault and the nearest start at which it
  works, tried out by the plan (over its seat a figure could sit up to 162° away from the `turn` that led into the sit
  without a word, and 78 of 242 starts that a message named did not work in 1000 random scenes; now all 509 in 2000 do,
  and so do the later ones that it names with them). Seated feet are planned, held and measured (they were up to 35 mm off
  in Three.js and 10 mm in the floor in Cycles).
- **Turning is continuous:** the body eases into and out of a corner over 0.2 s (its turning rate jumped by up to 56°/s in one frame),
  the last turn step pushes off into the walk, and a walk of 0.7 m/s or more off the body's heading leaves earlier: at once up to 60°,
  after 0.96 s up to 110° (before: 1.9 to 2.9 s). A slower one takes less of the turn into its first steps: at once up to 47° at
  0.6 m/s and 36° at 0.4, after 0.96 s up to 98 and 86°. Hips that still turn fast as a turn in place takes over come to rest evenly,
  and hips that make the rest of a turn alone take up to 1.5 s to catch up with it, and turn at about 75°/s at most (it was up to 176°/s where
  something new began to count right after a walk): over 1442 turns of 15 to 180° to an action without an end, after a walk, their
  rate jumped by up to 87°/s in one frame, now by 31°/s at most.
- **Turning back is even too.** The hips gave the turn of an action that ends back within 0.4 s, however far it was; now a turn of more
  than 25° takes longer, up to 1.1 s. After a walk, their rate jumped by up to 95°/s in one frame with actions of 1.2 to 4 s, now by up
  to 41°/s (more: docs/FOOT_CONTACT.md, "Known limits"). An action that ends before its turn steps could was often not turned to
  at all (142 of 864 looks of 60 to 180° after a walk); now the body turns to it as far as the pairs of steps take it that fit into
  its time, and the hips where not one does. As many pairs as fit are not always the farthest: a look of 3.35 s at 150° after a
  walk turned the body by 72°, one of 3.2 s by 130°; both turn it by 130° now.
- **Several looks in a row.** A second look the same way, before the feet had stepped back from the first one, twisted the
  hips by up to 40° against the feet, which the validator refuses, and could leave the body 65° off for the rest of the shot
  (1900 random scenes: 41 refused, 24 never came back; now none). Three looks or more could ask for a heading that jumped by
  up to a whole turn in one instant (26 of 1500 random rows of three); it is continuous now. Every turn goes the shorter way
  from where the body stands, and so does the way back after the last look: 120° to the left and then 120° to the right is
  one turn of 120° more, not one of 240° back, and the body completes the circle afterwards instead of spinning back. In a
  row of two looks the same way the body goes on from the first to the second (before, it swung back by up to 20° first). A
  kneel or a crouch right after a look faces its target as far as the hips turn (it stopped up to 11° short of that). The
  body stays with a target until the action lets go of it (it could turn back up to a second early, by more than 20° in 27 of
  700 single looks), and turns to one thing at a time: what is over does not lead it on, it comes to rest within about 5°.
  Several actions at one place are one thing, and the steps to one go on to the next when that is on the same way, also right
  after a walk (a second thing a few degrees beside the first began the turn again, and the figure came round up to 1.2 s
  later). In a pause of up to 1.2 s between two actions the body no longer steps half way home and back: it stays with the
  place, or goes on to the next one, unless something that the head does not reach from there is looked at meanwhile: then it
  goes home, as before. A sit that begins as an action up to about 20° to the side ends finds the hips back, without a step
  (they stayed askew for the rest of the shot), and before a sit the character no longer turns away from its seat: not to an
  action that begins with the sit, after it or up to 1.2 s before it and goes on through it, and not home from work at the
  place where it sits down, nor when it gets up and works on there. The face looks at a second target behind the body over
  the other shoulder when the body turns on through its back to it (it could look the other way for up to a second, 180°
  off). An action that is over as its walk ends no longer turns the body after its own end (up to 34°).
- **An arm of the procedural Three.js figure no longer jumps past a target behind the body.** In 52 of 480 scenes (a point, a reach, a press or
  typing towards a target all around the body) a wrist went more than 200 mm in 1/30 s, up to 1.02 m; now none does. No committed
  shot changes. The shared identity model and Cycles do not have this rule yet ([docs/KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md)).
- **No heel snaps off the floor.** The heel had 60 ms to rise before every step in place, however far it had to: at the steps
  to and from a seat up to 31° (3.1 m/s, 78 mm in one frame of 24 fps), at a turn step out of a recoil 51° (6.2 m/s, 154 mm).
  A heel that rises further now begins earlier, at most 133°/s on average (about 1.1 m/s); a foot in front of the hips is
  lifted at 8°, and the push-off knows where the acting holds the hips.
- **A swinging foot leaves the floor whatever its pitch.** A step onto or off the toes dragged the toe of the boot along
  the floor (a kneel 580 to 640 mm); now at most 2.3 mm.

The check:

- **New blocking QC check `foot-contact`** (contact metrics 2.8.0): a film fails when a foot is over the owner's limits (drift
  5 mm, penetration 2 mm, lift 3 mm, IK error 5 mm, no discontinuity, no unexplained lock loss), when a swinging foot drags
  over the floor by more than 5 mm, or when a shot with characters was not measured, not fully measured, or measured with
  another version of the metrics, for another renderer or with another locomotion. `fae approve film` refuses a film with characters whose QC ran before this check
  existed.
- **It measures the picture.** Vertices of the drawn sole and the drawn ankle are compared with the plan in every frame,
  in both renderers. A boot drawn beside its leg, slid under a planted skeleton, hidden, transparent, on a layer or in a
  collection the camera does not see, scaled to nothing or missing is over a limit or "not measured", which fails; so are a
  knee that does not stand over its foot (5°) or is not where the plan has it (5 mm), a kneeling knee over or in the floor, a
  thigh or shin of another length (5 mm), a hip off its plan (5 mm), a missing frame, and a foot outside the floor of the
  set.
- **Every rendered shot with characters is measured** (`qc/foot-contact/<quality>/<shot>.json`), a cached one without a
  current record again without rendering it. A measurement that fails is tried once more, an abort stops it, and a finished
  render is never lost to it. A Cycles shot is measured from the evaluated scene of its render and again from its kept
  report when the metrics change.
- **A crouch on a whole frame is measured.** At the instant a heel begins to rise the plan said heel and ball and its contact
  schedule ball and tip: a crouch after a walk of one or two steps, on a frame of the film, was "not measured" and failed.
- **A flight cannot hide a missing footprint** (contact metrics 2.6.0): a schedule that had lost a stance passed every limit, because
  nothing had to hold. Now a time without a stance has to be a flight of the plan, and in a flight the drawn body has to fall.
- `src/cli/foot-contact.ts` measures 42 staged cases, or the shots of a production (`--project`, `--shots`), with the
  procedural rig, the identity models or in Blender (`--backend cycles`, 39 of them), against the same limits, and refuses a case that
  the planner refuses.

One measured foot, one floor:

- **One measured foot for every reader.** `planShot` loads the measurements itself; before, audio, validator and shot key
  planned 10 of 96 walks of the measured characters with other steps than the picture (up to one step and 0.34 s in arrival).
  The plan reads the record of the build that is drawn; a foot of another build is `estimated`, reported by the validator
  and refused before a render. `fae characters check` lists every stale record, why, and what to run.
- **Generated bodies are measured** too; they walked on the procedural foot, with the sole up to 23 mm in the floor. The new
  stage `bodies` (between `preflight` and `runtime`, only for a cast with a generated body) makes and measures the body
  first; the spec and the preflight are then checked again, so a first run cannot draw what the second refuses.
- **The ball of the boot no longer slides in heel-off** (up to 9.7 mm before, at most 0.8 mm now): the tread behind the toe
  line follows the planted toes (`costume.py`; the identity assets change). A kneeling knee rests on what is drawn on it, at
  -0.1 to +0.8 mm for every library character and the five identity models (before: 5.5 mm over the floor to 20 mm in it).
- **The floor table has every level the sets draw**, and `tests/floor-parity.test.ts` compares it with rays cast on every
  set (2 mm).
- **The drawn steps are the ones the feet stand on.** The runtime's stairs and the floor table read one table. That closed a gap of
  5 cm between the top tread and the tier in the control centre, took a 2 cm lip out of its aisles, brought the last step of the
  observatory out to the round edge of its platform (it ended 5 cm behind it), and moved the stairs of the research platform out of the
  laboratory module's wall and from under a railing; its anchor `stairsBottom` is at their foot now.
- **The sets give way to the cast.** The laboratory's door stands open beside its approach, the control room's entrance is where people
  come in (x = 2, on the top tier) with a passage behind it, the outer desks of its row C stand 35 cm further out, and a stool that
  nobody sits on is pushed aside for who stands in its place. Before, five ARCHIVE shots walked or stood in them. The tipped chair
  lies on the floor, on a foot and the edge of its back; it was drawn 28 cm inside it (ARCHIVE 001 S10 shows it).
- **Characters keep their shadow** wherever they walk in the laboratory, in the corridor, on the platform and in the observatory: the
  shadow maps go to the lamps over them.
- **Paint has no height.** The road and its line, the service track, the deck lines and the drop zone of the platform, the
  corridor's lines, the biotech laboratory's line and the corridor behind the laboratory's door were drawn 1 to 15 mm over
  the floor and the corridor's grating 31 mm, so a walk across them was refused or sank into them. They are cut into the
  floor now, in both renderers. Sets array-exterior,
  biotech-lab, service-corridor and research-platform 1.1.0.
- **Nobody stands in the furniture.** The guard of testbed-hybrid-control S01 stood in the star of an operator's stool, where
  the story generator put every second operator. The floor table has the outlines of what stands on the floor, `fae validate`
  warns about a foot in one, the generator stages clear of them, and a test looks at the feet and legs of every committed
  production, and at the room between two characters. The guard moved, and the operators of
  testbed-production-film S01–S04 and testbed-hybrid-control S03, whose thighs were 7 cm in the desk top, sit on their stool.

Changed and fixed besides:

- **The validator refuses what no feet can carry:** a speed outside the band of its gait, an `end` that cannot be met, a turn
  toward a moving target, steps and slopes that no foot stands on, a walk that arrives after the shot for the time its steps, its
  corners or its run take (the error names both times), a kneel or crouch that overlaps another one or a walk, a recoil that
  begins during a kneel, a kneel shorter than its step back and up again. A later arrival and a balance step without a floor
  are warnings.
- **Changed:** new-production default B is version 2.0.0
  and writes nothing; the production plan reports `shots[].animation.locomotion` instead of the contact model, and its scene
  keys follow the locomotion version in its place (`v: 3`); a character contract's `collision.footContact` holds the locomotion
  label.
- **Fixed:** the validator accepted `@` names the runtime does not know (`@crate1`) and refused two it does
  (`@<cast>.handL`, `@<cast>.prop`); a walk on stairs validated although no gait climbed them (now one does); a
  walk without an arrival of its own was reported as late against "its authored" arrival; `point`,
  `examine` and everything aimed at another character read the pose of the frame rendered before (up to 1.05 m off after a
  jump in time); the arms swung with the leg of their own side; the shin stood
  36 to 54° beside the boot of the procedural figure on steps and in a run; in Cycles the front forearm of every walk was up to 28°
  further forward than in Three.js and the wrists 41 mm from theirs, and the knee bent 6 to 18° beside the foot (one knee now, that of
  the plan); the camera facts of the production plan reported a camera over the dunes as outside the walkable area; `look`, `point`, `press` and `reach` during a walk were skipped
  in Cycles; two members of the cast that are one character with two bodies shared their legs; the record of a frame that
  differed when it was drawn again was lost when the encode then failed; in Cycles the finger of a seated operator stopped
  up to 28.4 mm from the key it pressed (`testbed-hybrid-control` S03; now 0.4 mm); on open ground that is tilted sideways a knee
  turned up to 13° off the way of the walk as the heel rose, at every step, in both renderers (now under 2°); a walk whose path has no
  length was dropped without a word, and the character stood still (now a warning of the validator); `npm run validate:blender` and its
  documents named 27 Blender-gated tests where there are 37 (they are counted from the files now).
- **Removed:** contact models 2 and 3 of the Three.js runtime and the joint measurement of model 1
  (`measureFootContact` of the character engine): the contact metrics replace them. The exports of the legacy walk
  (`evaluateLocomotion`, `footstepTimes` and what belongs to them). Character contract 2.0.0.
- `planShot` keeps its last 64 plans by the hash of their inputs, and the idle sway of a character is sampled once per film:
  the 39 testbed shots with characters are planned again in 0.7 s instead of 2.2 s
  ([PERFORMANCE.md](docs/PERFORMANCE.md#the-locomotion-plan-of-a-shot)), and a generated story in about half the time.
- Motion QC measures planted feet with the same primitives as the production check; its numbers do not change.
- Every shot key changes once, so cached shots are drawn again: the plan is part of the key. With that entry left out, the 608 shot keys of
  the 13 specs are those of before, except in the two edited testbeds (`testbed-hybrid-control`, `testbed-production-film`)
  and in `testbed-generated-body` S02 and S03 (W23, below).
- Engine versions: character 3.0.0 (contract 2.0.0), render 2.7.0 (1.7.0), cycles 0.10.0 (1.2.0; scene contract 2.1.0),
  story 2.7.0 (1.2.0), audio 2.1.0 (1.1.0), qc 2.6.0 (1.4.0), motion 0.3.0 (1.0.0).

### Part VI close-out: clothes that bend, the laboratory's terminal, one set for a scene

- **The clothes of a procedural figure bend with its trunk.** The jacket was a stiff body on the waist, its skirt a stiff
  cylinder on the pelvis: a bent back opened a dark, ragged band between them. The cloth of the trunk is one surface from
  its hem to the neck now, skinned to the joints by where it lies. Zip, harness, lanyard, pockets, badges, tool and radio
  follow the cloth they lie on instead of standing free in front of it or beside the neck. In a walk the front thigh still
  comes through the hem of a jacket or a coat in most frames, by 14 to 25 mm (was 51 to 120 mm).
- **The laboratory's terminal stands 22 cm further back, behind the keyboard of its console** (lab layout 1.1.0). The
  keyboard stood inside its housing, and so did the hands of whoever typed there.
- **One set for a scene** (render engine 2.8.0). The dressing, the props, the materials and the open ground take the seed of
  the first shot of their scene, so a cut inside a scene no longer turns the chairs, changes the stains or moves the dunes.
  The camera, the particles and the sampling noise keep the seed of their shot. The later shots of a scene have new keys.
  The continuity check counts what the cast changes in the control room (a stool pushed aside, the open entrance) as an
  input of the set, so such a cut is listed and does not fail the film.
- **Checks before a render say more.** The validator warns of a film whose picture changes with its renderer (Cycles shots
  without a graded look beside Three.js shots). The preflight and the first stage of a run name what `fae validate` names:
  arm reach, seat heights and backends that fall back, before the warnings about the story; `fae validate` also names a
  check that a faulty spec stopped. The camera's floor fact looks at the way between two end points too, judged by the
  heights that the plan names (a camera a hundredth of a millimetre under the floor was reported as below it, at no place).
  What is wrong with a cast member's character or appearance file is said in one line, and not as a page of JSON.
- **The reference library knows the seed of the scene.** The hash of a reference scene has the shot that gives its set the
  seed, so a shot that joins or leaves the scene before it is reported as a change of the reference.
- Engine versions: character 3.1.1, render 2.8.0 (contract 1.8.0), cycles 0.10.1, story 2.7.1.

### Part VI close-out: generated bodies and their keys

- **A production no longer uses an outdated generated body** (W12). A body is used only by the generator's own rule: the
  same request, generator version, Blender, generator sources and asset files. Any other is generated again, and the log
  and the preflight say why. Before, two existing files were enough. Two runs that need the same body at once (two films
  that share a character) take turns: one generates it, the other uses it. Before, one of them failed.
- **The files a body is built from are part of its key** (W21, W22): the MakeHuman files the request reads and the version
  of the MPFB add-on (`assets.key`).
- **What is made from a body follows it** (W23). The drawn character names the generator with the keys of its sources and
  assets, so the identity model, the Blender build cache and the shots are made again with the body. The shot keys of
  `testbed-generated-body` S02 and S03 change once; no other key does, and none of ARCHIVE 001–003.
- **No key depends on where the output directory is** (W24). A generated body is recorded under `output/`, and Blender
  gets `FAE_OUTPUT_DIR`.
- **An appearance is built again after an edit of its generator** (W20).
- **Cancelling a run stops the Blender that prepares characters** (W28), at once instead of after up to 30 minutes, and a
  build stopped while it writes to the build cache no longer leaves its temporary file there for good: the next build that
  writes to the cache removes it.
- **Two runs that need the same identity model both get it.** Before, one of them could draw its character procedurally,
  with only a warning, because the other was building the model.
- New content keys use the strict canonical encoding, and a test keeps it so (W19). No recorded key changed.
- The shape, socket and size of an equipment part are in the geometry layer of an appearance (C-24 item 16); appearance
  0.5.1. Request hashes and look approval keys of appearances change once; no look is approved, and what is built is the same.
- After this change every generated body, identity model and Cycles shot is made once more: `builder.py` and the generator's
  inputs changed. The committed measurements are taken again for the same reason.

### Trial renders draw the newest library

- **Look-dev never draws an old figure in silence.** `fae stills`, `lookdev`, `lookdev-story`, `lookdev-cast`, `lookdev-cycles`,
  `lookref` and `grip` draw the shared identity models by default. When a model of the drawn shots cannot be built (no body data, no
  Blender) they stop with the reason; until now they drew the procedural figure and exited 0, with at most a warning in the
  log. Drawn cast members that the library has no newer figure of are named. `--as-production` (`--no-model` in `grip`) is the way
  out: it draws the figures that a film draws today. Test: `tests/trial-figures.test.ts`.
- `fae exposure` judges the film to come, so it draws the figures of the film: with `threejs.cinematicIdentities` on, the identity
  models (it drew the procedural figures all the same); with it off, it names the cast members that have a newer figure.
- Productions are as before: `fae produce` draws the identity models with `FAE_CINEMATIC_IDENTITIES=1`, which a test film
  needs, and writes a substitution with its reason into the character contract and the production record.

### Part VI close-out: records, versions and clean-up

- **`fae retitle --rename` moves a production whole or not at all.** It wrote `production.json` outside the record lock
  and left a catalogue with paths under the old id. It now takes the run lock and the record lock, and refuses, with
  nothing moved, a production that has catalogue versions or a run in progress, also a run started with another
  `FAE_OUTPUT_DIR`. A step that fails (a full disk, a move to another file system) is undone with those before it. After
  a kill, which undoes nothing, the same command finishes the rename. The next run of a renamed production keeps its
  working state in `output/<new id>`: `state.json` still named the old id, and was written to that directory again.
- **Ctrl-C ends a run in order, also while it is busy.** `npm run fae` (and `physics`, `deformation`, `motion`, `detail`)
  started the `tsx` command, which kills its child about 60 ms after a signal the child has not confirmed: a runner that
  was hashing a film ended with nothing recorded, and the next command had to find that out. The scripts now start
  `node --import tsx`.
- **A version directory holds everything a run records.** `characters.json`, the run's character record, is copied into
  it, and the ProRes editing master (`delivery.outputs: master-prores@1.0.0`) is linked, checked and recorded as the
  output `master`; before, the next compose replaced the only copy. A master that does not match its film is recorded
  as missing, and the film is registered all the same.
  The run's records in it name no local directory: the reason a shot fell back from Cycles listed the Blenders tried,
  which can be in a home directory, and it went into the version, its delivery package and the committed catalogue.
- **The QC report names its film as records do, and no local directory anywhere** (W27). It held the absolute path of the
  run, and `fae deliver` of a production without catalogue versions compared it, so a production moved with its output
  directory could not be delivered; what a check said of a file (the continuity resolution, for one) still named the old
  place in the package made after the move. Reports made before still work.
- **`fae clean <id> frames` frees the Cycles frames of a shot that no longer asks for Cycles.** They were kept for good
  as a recovery point no render uses; `fae frames` and the preflight name them as stale. What the shot asks for
  decides: a session without Cycles, or a shot that fell back to Three.js, loses nothing.
- **What a delivery that crashed leaves is cleaned.** A package or outbox directory still being built goes with the next
  run or `fae clean`, once its writer has ended; an outbox directory no send records goes with
  `fae clean <id> outbox --yes`.
- **An approved final of ARCHIVE 001–003 is recorded in git** (P6-O2). Approving one also writes its catalogue entry to
  `projects/<id>/catalogue.json`; every other version of theirs stays in the untracked local catalogue. `fae catalogue`
  reads both, and where they differ it keeps what either records: every delivery, with the receipt or confirmation that
  is further. No ARCHIVE film was approved here.
- Cleanup: the directory lock tests "another boot" in one place (Graphify C14); no behaviour change.
- **A lock goes with a renamed directory in every variant** (Graphify P23-1): `withDirLock` took `movedTo` and ignored
  it, so a run that renamed the directory it locked would have left the lock there. No command used it that way.

### Part VI close-out: media, CI and Blender processes

- **An interrupted shot resumes at preview and high too** (KF-2). The seek-determinism gate now draws every quality tier
  and passed at preview and high, so a shot interrupted at those tiers continues from its last kept frame instead of
  rendering again from frame 0, and `render --shot S --frames a-b` works there.
- **Preflight checks the outputs the spec asks for** (ENC-2). A production with `delivery.outputs:
  master-prores@1.0.0` ran without a word about a missing `prores_ks` encoder or `mov` muxer, and its disk plan left the
  master out. Preflight now reads the outputs from the spec: the missing encoder is a warning that names the
  `master-skipped` downgrade the run will take, and the disk plan counts the master per frame (1.05 MB, above the
  28.4 and 29.4 MB/s measured on a 1080x1920 30 fps testbed film; the flat 30 MB/s bound was wrong at another frame
  rate).
- **A Blender whose starter is killed while it starts ends too** (BL-2). `setpriv --pdeathsig` set after the parent had
  already died never fired. The started shell now ends when its parent is not the process that asked for it.
- **The character-detail commands start Blender through `runBlender`** (BL-3), as every other command does, so it ends
  with them; `src/cli/detail.ts` used `spawnSync`.
- **The Blender gates cover every Blender test** (BL-4). Four gated files were neither in the Blender validation nor in
  `verify` step F7, so a branch could change the code they test, skip them and pass. Both lists now hold them, F7
  watches the pipeline stages they run, and a test finds the gated files by their use of `findBlender`, however the
  skip is written.
- **No CI job uploads a film to the public repository** (OD-6). The manual `draft-film` job uploads its QC report only,
  and a workflow rule refuses an upload of anything but reports, logs and stills named as files outside a private
  repository.
- **CI's `integration-render` job has 90 minutes** instead of 75 (KF-2): with the seek gate at four quality tiers, a
  runner three times as slow as the fastest seen would have reached the old limit when one heavy test ran to its own.
  The first test of `tests/continuity-runtime.test.ts` has 600 s instead of 300: it took up to 261 s in CI. The measured
  times are in `docs/TESTING.md`, "Sizing rule".
- **An unhandled promise fails a test** (DF7): `tests/floating-promises.test.ts` uses TypeScript's own checker. It
  found one, in `character e2e-failures`, whose failure ended as an unhandled rejection. It reads every value a statement
  leaves unused (branches of `?:`, `&&`, `||`, `??`, unions, arrays), and a `.catch` or `.then` counts only with a
  handler.
- **`fae engines` prints DISABLED only for an engine `config/engines.json` can switch**, and the activation report names
  the variable whose value it refuses (W2).
- **The visual QC map names the character checks** (RQ-4): `character-contract` and `continuity` for missing assets,
  character appearance and identity changes.
- `docs/DEPENDENCIES.md` and ADR-037 name the browser that draws in a cloud session (Chromium 158.0.8127.36) and in CI
  (153.0.8010.12): a byte comparison of the two changes both the browser and the CPU.

### Part VI close-out: looks, rigs and measurements

- **Rig lights stay inside the room** (V006). Seven rigs of 1.0.0 placed a light above a ceiling or behind a wall or a
  door of the library's sets. Cycles shadows it there, Three.js does not, so the emergency key lit the figure red in one
  renderer and not at all in the other. New versions `emergency`, `industrial`, `laboratory`, `high-contrast`,
  `low-key`, `warm-interior` and `backlight-rim` 1.1.0 give the same light on the subject from nearer; the looks that
  use them have a 1.2.0. Published versions are unchanged, so no film moves. On the reference scenes the figure's
  luminance, Cycles over Three.js, goes from 0.43 to 0.99 (S04), 0.37 to 0.80 (S05) and 0.47 to 0.73 (S11); S08 gets its
  second outline back in Cycles, but its gap grows (1.64 to 2.54). All of it is the steam, which only Cycles lights: in
  clear air the same shot is at 0.93.
- **`fae validate` warns about a rig light outside the room** of its subject, with the distance and the side
  (`src/core/look/rooms.ts`).
- **The reference check never passes a region the run did not measure** (W29): a missing region or renderer is "not
  measured" and fails the check, a run that holds no scene of the library is refused, and the comparison summary escapes
  its cells.
- **`fae estimate` compares the Blender a cost was measured on with the production one** (W33) and says so when they
  differ; the Cycles frame and MP4 sizes are still those of 4.5.17.
- **`bench-render` times three different frames of every shot**: shots shorter than 1.4 s timed the same frame twice.
- **`character-sequence` refuses** an option without a value, an unknown option and a repeated one (CF12).
- **A rig export is checked against its schema when it is read**; a broken file, or one that is cut off, is refused with
  its path. The Blender side writes `rig.json` last and whole, so an export that stops leaves none.
- Documentation: ambient occlusion (GTAO) is on at the high and final tiers, not at final only
  (`README.md`, `docs/COLOR_MANAGEMENT.md`, `docs/KNOWN_LIMITATIONS.md`, `docs/RENDERER_COMPATIBILITY.md`).

### Part VI close-out: the Cycles adapter

- **A character in a Cycles shot no longer jumps.** The lean towards a low key was applied whole on the first frame of
  the action, the fingertip was put on its goal only at the last, a pointing arm turned its elbow over in one frame,
  and the hand that acts could change over. Two arm actions that overlap changed the hand and the head over in one
  frame too, and the head turned over above a key out of reach. The lean and the hand of an action are now found once,
  the arm is solved in closed form on every frame, and everything comes in and goes with the action.
- **The arm of a press in front of the chest goes around the suit.** At a button on the middle line, 0.55 m away, the forearm
  went up to 2 cm into the chest pack, standing or seated. And a trunk leans towards a high target only as far as that brings
  the shoulder nearer; it went on to its limit, and the arm of a kneeling character through the helmet.
- **A face over a kneel or a crouch looks down to its hand.** It was held at 40° under the horizon, so over a crouch that presses a
  low key it looked 22 to 28° too high; the limit counts from the trunk that the posture bends now.
- **The belt keeps one vertex count** however the waist bends it, so a frame corresponds to the next vertex for
  vertex.
- **The fingers of a Cycles character bend about their joints.** They swung sideways, across each other: in the
  operator's relaxed glove 649 pairs of triangles of two digits cut each other, now 110. The arms hang as far out as
  what the character wears asks (15 to 19° instead of 7°), so hands and forearms stay out of the suit in the idle, the
  walk and the carry, and go around it on their way to a target.
- **Both tablet grips are fitted to the drawn hand in Cycles.** The carried board hangs plumb (it leaned 42°) from a
  straight wrist, the fingers and the thumb touching it, and the board that is read from lies on the palm with every
  finger under it (it cut 4.8 mm into the palm, with the little finger 24.9 mm below).
- **`kneel`, `crouch-inspect` and `recoil` are drawn in Cycles.** The feet, the pelvis and the legs come from the
  shared locomotion plan, the upper body has the numbers of the Three.js clips, except that the arms of a recoil stay
  out of the helmet; such a shot was refused before. `operate`, `examine` and `startle` still are.
- **A shot's `post.flash`, `post.glitch` and `post.fade` reach the Cycles frames**, at the same times and by the same
  math as in Three.js.
- **`glass-visor@1.1.0`**, a visor the face behind it is seen and lit through (81 % of the light of an open helmet;
  `glass-clear@1.0.0` 62 %, `glass-visor@1.0.0` 4 %). Opt-in: `glass-visor@1.0.0` stays the default and no film changes.
- **Blender 4.5.17 and 5.0.1 draw the same helmet.** Converged pictures agree within 1 %, previews on one noise
  pattern within 2 %. The two choose different patterns by default, and at 16 samples a glossy visor's reflections are
  hit or missed, which is the plausible explanation of the darker head once recorded for 5.0.1 (that frame was not
  repeated with its seed). The adapter names the pattern now; production frames (5.0.1) keep the one they had.
- The character sequence probe judges a vertex by the way the bones it belongs to carry it, and a swinging part by its
  spring; it also builds the characters again (its call had fallen behind `build_character`, which a test now checks
  for every such call).
- Keying a character's poses takes seconds instead of minutes: what it wears is left out of the scene's evaluation
  meanwhile (118.9 to 3.5 s for the operator of S03 when it was changed, the same 1147 curves key for key).

### Physics engine 0.3.0: garments that pass, motions that pop less, cloth that resumes

- **No garment check fails after the fit** (C5-CF2). On five characters in seven poses 27 of 91 checks fail as
  exported, 2 failed after garment fit 1.0.0, none after 1.1.0; the measurement and its limits are unchanged. A last
  step moves cloth sideways where the height fit cannot: the collar of e2e-03 in `reach` 2.25 → 0.56 %, the inner
  layer of e2e-02 in `sit` 2.07 → 0.71 %, limit 2 %. It never keeps a state in which a passing check fails. The Part
  II gate on the corrected body passes 91 of 91 as well (`docs/deformation/benchmarks/part2-gate-part6-fit11.json`).
- **Hands go through cuffs, not through cloth, and hems do not cut the skin they lie on** (CUFF-SKIN). G12 counts
  triangles of visible skin that cross a garment, unless the garment covers all three corners: 1363 pairs as exported,
  890 with fit 1.0.0, none after. G12 also prints the pairs of skin that is covered at all three corners, for
  information (946 as exported, 457 after). The definition of the check changed: G12 fails when a pair is left, before
  it only reported `contactInside`; G08 has the crossings as a fourth count. No limit moved.
- **A frame of a motion is placed from the frame before it** (G6-POP, `src/core/key-blend.ts`,
  `src/core/near-motion.ts`). The best fit of a pose is no continuous function of the pose: with each frame fitted
  alone, the last bits of a held pose moved two layers by 2.44–14.81 mm a frame. Now the fits of the frames around it
  are blended, the skin takes the cloth along, and a particle moves towards the blend by no more than what moves near
  it, seen from the particle, and by at most 4 mm. A particle that is too deep in the skin comes out as far as that
  takes, and it alone; other cloth moves further only near a place where a check fails otherwise. Over skin at rest the
  cloth rests, also on a figure that travels or turns. Largest step of a garment particle from its skinned position in
  one frame (`stepM`, new; `popM` compares two lengths and misses a step against or across the motion): 3.45 mm in the
  g6 sequence (pop 3.36 mm, 16.11 mm before), 7.10 mm on a loose garment (22.79 mm with each frame solved alone),
  6.38 mm on two layers that sit down in nine frames (58.62 mm alone) and 6.78 mm in one second at 24 frames per second
  (54.71 mm alone). No check fails in any frame of the four (benchmarks g6–g9), on the two layers without a margin. The
  result depends on the frame rate: the limits count frames. A particle that such a frame leaves too deep in the skin
  counts for G03. In such a frame the last step corrects only what a failing check needs, near the place where it
  fails, and tries the solutions of the poses beside it too: before, single particles went there and back by up to 4
  mm, covered skin showed over a collar in two frames of g7, and a seated pose that a hand comes back to failed G12 in
  one frame. Two causes of failing frames are fixed with it: the corrections of a cloth face stopped after 24 rounds
  before they had settled (now 96, the tolerance is unchanged), and the last step could trade a few allowed vertices
  for skin that crosses the cloth.
- **Cloth of an armpit keeps the skin of its own limb.** Where an arm comes through the cloth of the trunk, the fit
  took the arm for the skin of that cloth and put it out on the arm's nearer side, which changed from one frame to the
  next: steps of 18.78 to 26.35 mm in blends of e2e-03, with no failing check. Now 4.27 to 6.97 mm in the same blends.
  The inner layer of e2e-02 through the outer one goes from 0.30, 0.83 and 0.47 % to 0.24, 0.71 and 0.30 % in `stand`,
  `sit` and `present`.
- **Single poses between the exported ones.** A pose between them that is fitted alone can still fail: with the joints
  turned 4 of 316 poses of two characters do (G12, a hand on its way through a loose hem; as frames of a motion they
  pass, there and back), and 3 of 465 blends in which the vertices move in a straight line (an arm on its way is a
  fifth of its length there, which is no pose of a figure). G05 and G12 report them. The last step has a wider rule for
  creases and overlapping parts, which it uses where a check still fails.
- **G04 says how deep cloth lies between body parts that overlap.** G03 leaves those particles out, as in Part II; 14
  particles in the armpits of e2e-03 are under their skin that way, up to 2.94 mm in four poses and 6.01 mm in
  `present` (limit of G03: 2 mm); counted in G03 they would fail it in five of the 35 poses.
- **The skin normals the fit reads have unit length.** They were as long as the angle around the vertex (about 2π), so
  every cosine of the fit was compared with a limit about six times too small. The limits are written as the angles
  that were in force.
- **A hard part on a garment presses it down where it can** (G4-SIT): a hip box in `sit` failed G10 and G11, it passes
  now. A part beside a hem, clear of the cloth, presses nothing.
- **A cloth resumes bit for bit after contact** (CLOTH-RESUME). The solver kept contact state that its snapshot does
  not hold. Worlds with cloth or soft bodies now renew it every 10 steps, and a snapshot off that grid is refused.
  Runs with cloth in contact end in another state than before (`e2-cloth-drape`); rigid runs are bit-identical.
- **Contract 2.0.0** (`fae.physics.garment/2`; PULL-FRACTION, UNTESTED-OPTS, SD-3): fields that nothing read are gone
  and refused, `release.pullFraction` of the foot contact among them. Every option that stays has a test: priorities,
  `collide`, `gapM`, `regions`, three layers, a jointed part resumed from a checkpoint.
- **A contact of a lone garment is no longer called a layer contact** in its diagnostics when a face was raised over
  the skin.
- Recorded state hashes of a rigid run, a cloth run and a garment solve (DETERMINISM-X), a brute-force reference for
  the C5 measurement (MEASURE-REF: it was right), a collar case for e2e-02 (T-CASE-6), and tests of the pictures of
  `garment/diagnostics.ts` (GARMENT-DIAG: the cross-section was drawn upside down against its own description, and
  labels were not escaped; both are fixed).
- Still opt-in and refused in production: no film changes, no shot key moves.

### Motion engine 0.4.0: feet that hold their place, a run with bounds of its own

Close-out of Stage III Part VI (global stage 4). Validation only: no production stage calls the motion engine, no shot
key changes.

- **Fixed: the planted foot crept.** While the heel rose, the ball of the foot moved up to 22.9 mm off its place
  (e2e-03, 15.6 mm on e2e-01) when the body passed over it obliquely: the ankle's sideways limit clamped the foot and
  the ankle stayed on its target. The foot now turns on the ball within what the ankle allows; the ball stays within
  0.0 mm.
- **Fixed: a foot jumped as it landed.** The swing arrived at the scheduled foot, the planted foot stood where the
  ankle's limits put it: up to 18 mm in one sample of a walk and 22 mm of a run at 240 samples a second, and on the
  last step of a walk the forefoot slapped down 17 mm in one frame and rose again. The swing now starts and ends at
  the real planted foot, on a leg as long as the planted one (at most 0.8 mm in a walk and 2.6 mm in a run; the tip of
  the toes 2.8 mm), and a plan is the same at any frame rate.
- **Fixed: the walk went on soft knees.** The knee was bent 20–30° as a foot landed and 42–49° on the planted leg as
  the other foot landed, and pushed off at 53–66°; now at most 15.1°, 18.7° and 46.1°, inside the range of 42 recorded
  walkers (Fukuchi, Fukuchi and Duarte 2018: 15.8°, 19.6°, 51.0°) in straight, diagonal, curved and turning walks on
  all three bodies. A body stands with its knees 8° bent instead of 16–18°; the hips of a walk are as high as such a
  leg lets them be, never faster than 0.35 m/s down and 0.25 m/s up, and lowest and highest when the walkers' are; the
  heel is 45° up as the foot lifts, and the foot is half way down 0.09 of a step after its landing, as theirs is.
- **Fixed: walks at an angle.** Their steps came out up to a fifth longer than the longest of the gait (0.87 of the
  leg instead of 0.72), and some set a foot so far across the other that it landed on one edge and settled by up to
  3.9 mm in 1/240 s; they take one step more now. A way of more than 41° off the body's heading starts with a turn in
  place (it was 50°, and one edge of a sole went up to 6.9 mm into the floor); and a walk ends facing its goal: a foot
  was up to 14° off it and is now within 8°, a turn of 41 to 60° at the end takes the last three steps instead of two,
  and the turn on the spot asks for each foot.
- **Fixed: a foot that turned on its ball stopped dead** (its turning changed by up to 516° a second within 1/240 s,
  now by at most 129°), and a walk that set off with the foot that had just turned folded the standing knee to 20.0°,
  past any walker's.
- **Fixed: the hips moved faster than the walk's own bound** (15.3, 15.6 and 15.7 mm per frame against 12): now at
  most 11.0 mm on all three bodies.
- **Fixed: the knee was thrown straight at the end of a swing**, up to 18.9° in one frame (e2e-03): the swinging foot
  now travels as evenly as captured feet do (peak speed 1.5 times its mean instead of 1.875; captured 1.41). Knees
  turn at most 14.7° in 1/30 s on all three bodies, and the pose-pop warnings of the walks are gone.
- **Fixed: a cup carried into the edge of the surface it was taken to.** On e2e-03 it went 8.8 to 55 mm into the
  counter or shelf; no stage measured it. Cup scenario 1.2.0 raises the cup on the way, elbow out to the side, when
  the cup would enter the surface or pass it by less than 10 mm, and `carry-walk` fails when the cup or the hand does.
  Every stage measures the hand against both surfaces; the lift and the carry walk used to report 0 without measuring.
  The reference, moved and left specs complete on all three bodies.
- **Fixed: the emptied hand swept through the cup.** Its way back led by the carry position, where the cup now stood:
  the fingers passed up to 42 mm deep through it (e2e-01 10 mm and e2e-03 23 mm in the reference run) and no stage
  measured them. The hand now comes straight in to the body, rises over the cup where that stands between the two, and
  `recover` fails when it goes deeper than 1 mm. The stage lasts 1.8 s instead of 1.1: the elbow opened by up to 38.5°
  in one frame, now by at most 14°. Every stage reports the largest turn of the arms (`armTurnDeg`).
- **Fixed: no way back past a high counter.** On a counter of 1.1 m the emptied hand of e2e-01 went 19 mm into the
  edge on its way to the standing pose, and beside a counter that stands right at the table the standing hand itself
  hung in the table. The hand is now led down beside the surfaces, up to 0.2 m further out and 0.06 m further back,
  and the body stands up to 0.3 m aside where its hand would hang in one; `recover` still fails, with the reason,
  where no way exists. On e2e-03 the shoulder went 46.6° past its range: from a raised cup the elbow stays below the
  hand now (`recoverElbow`). The hand that lets go backs off no further than 95 % of the arm (`backOffReach`): from a
  stand aside the elbow snapped straight, 23° in one frame.
- **Fixed: a wrist bent on the way to the place.** Of two turns of the cup that suited its rest and the pose above it
  alike, one bent the wrist of e2e-01 by 5.7° half way there (`moved`). The choice looks at that pose as well.
- **Fixed: a hand that opened into the surface.** The place took the least knee bend that brings the wrist within 5°
  of its rest pose. A wrist 1° off led the opening little finger of e2e-02 2.5 mm into the counter, so a rest pose now
  also needs room for the open hand.
- **Fixed: a leaning cup was set down with its rim in the counter.** The stage and motion QC measured the middle of
  the base; on e2e-01 the cup leant by 0.8° at 1.1 m beside the table and its rim was 1.3 mm in the top. It is set
  down on its rim now, and the gap is that of its lowest point.
- **Fixed: a heel through the table on the way to the counter.** The place to stand was chosen by the soles where they
  stand. With the left hand, a heel of e2e-02 passed 1.1 mm deep through the table as the foot turned on its ball. The
  walk there is measured now, frame by frame.
- **Fixed: fingers through the edge of a high table on the way to the cup.** The body of e2e-03 now stands square to
  the table of `moved`, and every raised approach arc took its fingers 6.0 to 8.4 mm into it. On those arcs the hand
  now comes up before it goes forward (`approachEarly`).
- **Changed: the run is this engine's own** and is tested on three bodies against 31 recorded runners (Fukuchi,
  Fukuchi and Duarte 2017): cadence, flight, landing place, pelvis range and hip change inside theirs, the knees not
  above any of them. Its hips and knees change in a frame as theirs do; the hips of two bodies used to change less
  than the calmest runner's.
- **Fixed: the heel of a running body came down in the middle of its stance** by 13 to 27 mm and rose once more. It
  stays up now (0.01 mm at most).
- **Fixed: jumps between two samples of a run** at 240 a second, in runs to one side, over a change of pace and before
  a turn on the spot. The planted heel turned to the way of the next step all at once as the landing roll ended (up to
  31 mm), and the hips jumped by 4 to 14 mm between two stances. Now at most 2.1 mm and 0.6 mm; the hips turn over a
  crest as gently as a runner's (`HIP_CREST`). The tip of the toes was held on the floor as the foot lifted and jumped
  after it (3.5 mm), and stopped at once where the foot came flat and its heel rose within one sample (2.6 mm); it
  rises with the ball now, and the foot rolls over its flat position gently (`RUN_FLAT_SOFTNESS`).
- **Fixed: runs at an angle.** From 23° off the heading on a sole went up to 5.1 mm into the floor, at 46° 5.7 mm. A
  run turns on the spot first from 20° on (`RUN_TURN_FIRST`; it was 50°).
- **Fixed: only the working hand was measured.** Beside a counter of 1.1 m the free hand of e2e-02 went 196 mm deep
  into it and its right shank about 70 mm into the table, and all 16 stages passed; in the three specs the free hand went 20
  to 37 mm into a surface in five of nine runs. Every stage now measures both hands, both arms, the legs, the soles
  and the trunk (`bodyIntoSurfaceMm`) and fails when one is more than 1 mm in. The free arm is held in front of the
  body where it would come nearer to a surface or the cup than its skin stands from its line (0.21 of the forearm),
  and the body stands where its legs have room, its toes 105 mm clear of the edge (100 mm before).
- **Fixed: the carry over a high counter.** At shoulder height the cup was held so close to the body that the wrist
  passed its range: e2e-03 failed from 1.0 m beside the table on. It is held up to 0.2 m further forward now, and all
  three bodies complete at 1.1 m.
- **Fixed: motion QC read the top of a turned support along the world's axes**, so a cup on the corner of a turned
  counter was `unsupported-object` and one beside it could pass.
- **Added: a planned walk on the physics engine's ragdoll** (`ragdollWalk`, `npm run physics -- feet`): foot checks
  F01 to F03 pass on three bodies with a part on the belt.
- **Motion QC thresholds compared with free motion capture** (100STYLE: Mason, Starke and Komura 2022, CC-BY-4.0):
  none changed. A comparison is not a calibration: all but two stay provisional.
- Every motion track and cache key is new (generator `motion.scenario.cup@1.2.0`). Engine 0.4.0, contract 1.1.0
  (additive).

### Tests: the machine they run on no longer decides the result

- **The general time limit of a test is 120 s** instead of 60 s. It guards against a hang; on a machine that also
  rendered it stopped two tests that take a fraction of it alone.
- **A test run started from a git hook leaves the repository alone.** Such a run gets `GIT_DIR`, and the `git init` of a
  test in its temporary directory then wrote `core.worktree` into the configuration of this repository.
  `vitest.config.ts` takes git's location variables out before the test workers start.

### `npm run load`: how loaded the machine is

- One command for a cloud session, a Mac and Windows (`scripts/load.mjs`, no dependency): processor, memory, disk, the busiest
  programs and a verdict, `room`, `busy` or `overloaded`. `--watch` repeats it, `--wait` returns when there is room for a
  heavy job, `--json` is for scripts. In a container it counts the memory that the container's limit leaves, not that of
  the whole machine. A value the system does not give is "not measured", never zero
  ([docs/DEVELOPMENT.md](docs/DEVELOPMENT.md), "Load of the machine"). `--wait` ends in time and with its
  exit code also while nobody reads what it prints: until now a full pipe or a paused terminal held it.
- **Not tested on a Mac:** the tests only imitate the output of the macOS tools. `.github/workflows/load-macos.yml` would run
  it on one, by hand; GitHub had no free runner. Windows (`load-windows.yml`): there the reading asks PowerShell once, in numbers that
  do not depend on the language of the system, and has a queue of waiting threads in place of a load. The Windows run is green.
- The clean-up that does not wait for the end of a stage starts above 95 % of the disk used, not 80 % (the owner's decision;
  CLAUDE.md, docs/DEVELOPMENT.md); the monitor calls the disk busy from there when less than 50 GB is free.

### `npm run power`: the machine by priority

- `npm run -s power -- run --priority critical|high|normal|low -- <command>` waits for the command's turn, gives it its share of
  the processor while it runs and ends with its exit code. Less important tasks get what the more important ones leave;
  those started with `--pausable` are held while a more important one misses processor or memory, for 5 minutes at most. A
  shell with job control in the command does not see its jobs stopped; `script` and what runs in it is not held.
  `status` says who gets what and why, `set` changes a priority ([docs/DEVELOPMENT.md](docs/DEVELOPMENT.md), "Power by
  priority"). No service, no dependency, no administrator rights; it never ends a program and never holds one that was not
  started for it.
- `manage --rules <file>` gives the same shares to programs that something else started, found by the folder they work in
  (Linux), and gives them back when it ends or a program works elsewhere. Where only nice values count, an ordinary account
  could not do that: there it leaves the shares as they are and says so.
- Measured on 4 cores that other work kept busy, two programs that both want all four: 0.85 and 0.77 cores without it, 2.51
  and 0.16 with it (`critical` and `low`). One `run` takes 0.4 % of a core.
- On Windows a task gets a priority class and its turn, its workers and its exit code as elsewhere; nothing is held there and
  there is no `manage`. docs/DEVELOPMENT.md has one table for the three systems, "Load and power on Linux, macOS and Windows".
- On macOS (**not tested on a Mac**) a less important task goes into the background state while a more important one misses the processor, and comes out
  of it again. That needs no administrator rights, whatever the kind of account; `sudo` is neither needed nor advised.
- Small computers: with 1.5 to 5 GB of memory free, equal tasks that did not say what they need run one after the other instead
  of never, and a less important one that does not end keeps no more important one waiting.
  Tests take seven machines from 2 cores and 4 GB to 128 cores and 512 GB through the same rules.
- `.github/workflows/load-windows.yml` runs its tests with real programs on Windows (green on 2026-12-27).
  `load-macos.yml` does it on macOS, by hand only: not tested on a Mac, because GitHub had no free runner.

### CI: the unit tests in two jobs

- `static-and-unit` ran every test file and took 14 min 50 s of its 20 minutes with locomotion 2.0.0 (run 51474985164).
  It now runs the quick tier, and the new job `unit-heavy` the heavy files of `tests/tiers.json` beside it
  (`npm run test:heavy`, `FAE_TEST_TIER=heavy`), after the same dependency gate; `integration-render` waits for both. No test is left
  out: `tests/verify.test.ts` compares the two tiers with the list of every file, and `tests/ci-workflow.test.ts` reports a unit job that is
  missing, optional or runs another command. `npm test` and `npm run check` still run every file.
- The CI verdict of `npm run verify` requires `unit-heavy` too.
- Four more locomotion test files are in the heavy tier: `gait-steps`, `gait-run`, `open-ground`, `locomotion-validate`.

### CI: a package mirror that hangs no longer fails the run

- The run of `main` after pull request 22 failed without testing anything: `apt-get` hung for the six minutes its step
  has. The four jobs that need ffmpeg now install it with `scripts/ci-packages.sh`, which downloads in up to three
  attempts of at most 100 s each (the normal run takes 16 to 48 s in all) and then installs from the downloaded files.
  It also prints what it waits for. The Chromium download has a limit of its own.
- **Nor does a slow one** (2026-12-28: 94 MB at 0.35 MB/s or less stopped two jobs before their tests). An attempt that brought
  something no longer counts as failed: the next one goes on with the files it has, for up to ten minutes in all. Packages that
  ffmpeg only recommends stay out, about 40 of the 94 MB. The step has 13 minutes, `static-and-unit` 30.

### Deformation engine 0.7.0: the skin correction no longer jumps between frames (H1)

- **On a track the correction changes only within a budget of the skin's own motion**
  ([ADR-052](docs/deformation/adr/ADR-052-correction-within-a-budget-of-the-motion.md)): from one frame to the next by
  at most 0.8 of the largest motion of the skin within 50 mm of the vertex (0.25 mm where that is less) and at most
  8 mm, and not at all while a pose is held. The largest change falls from 12.96, 25.85 and 17.48 mm to 8.00 mm on the
  three e2e bodies, with no more contact pairs, contact depth or folded faces than the default of 0.5.0. **H1 passes
  on the three tracks of its rule**, which was committed before the runs (docs/deformation/TEMPORAL.md §12).
  `config.temporal` is `path-envelope` by default; `per-pose` stays selectable. The blend `key-blend`, which had
  missed the rule, is removed again; no released version had it.
- Large steps are smaller, hardly fewer (§12.9), and contact between two frames is not solved (§12.6). On one other
  motion, outside the rule, one clause misses: the mean contact depth is 0.006 % above the default of 0.5.0 (§12.10).
- The thumb stage of the default stack works on stretched skin only, which takes the additional pairs out of the held
  grip of e2e-02 (264 → 255 a frame; 257 with the default of 0.5.0). C10 stays at 381 of 384 in Blender and in the
  mirror on sixteen bodies and 72 of 72 on the e2e bodies, with less margin: 81 of 192 counts equal their limit, 25
  before.
- New: `src/core/path-envelope.ts`, `src/engines/deformation/near-motion.ts`. The engine is validation only: no film,
  approval or production cache key changes.

### Deformation engine 0.6.0: a new default skin correction; a blend over time that missed its rule

- **New default stack** ([ADR-051](docs/deformation/adr/ADR-051-default-stack-and-opt-in-blend.md)): `tension-relax`
  2.0.0 at the hip and now the shoulder, `tension-relax` 2.0.0 at the thumb, `joint-volume` 1.1.0 at the shoulder,
  `skin-contact` 2.1.0. The engine is validation only: no film, approval or production cache key changes.
- C10 on sixteen bodies: 381 of 384 in Blender (378 before) and in the mirror (379), no check lost; the three e2e
  bodies 72 of 72 (71 before: one finger pair of e2e-03 `P0`). The raised shoulder loses 13.7 to 24.5 % of its volume
  instead of 27.9 to 42.6 %. No stage moves the head (before: 1.85 mm in one of 96 poses).
- C5 in the Part II gate: 89 of 91 as before with garment fit 1.0.0, 91 of 91 with fit 1.1.0.
- **H1 stays FAIL in 0.6.0** (solved in 0.7.0). A blend of the corrections over time lowered the largest change per
  frame by about a third on the three tracks, but no candidate met the rule committed before the runs
  (docs/deformation/TEMPORAL.md §11). It was removed in 0.7.0; its kernel `src/core/key-blend.ts` stays, because the
  garment fit on a motion uses it.
- New: `trackDeformer`, `contactDepth`, `joint-volume` 1.1.0 (weights fade to zero at the head), and a pin of the
  default stack's bits that CI repeats on another machine. The default of 0.5.0:
  `--correctives tension-relax@2.0.0,skin-contact@2.0.0`.

### Deformation engine 0.5.0: skinning 2.0.0

- **The skinning functions of the deformation engine are written again from the published method**, independent of any
  other implementation (`src/engines/deformation/skinning.ts`, `math.ts`; Kavan et al. 2008, with the rotation of a bone
  from its polar decomposition; the inverse of a bone matrix from the cross products of its rows). The engine is
  validation only: no film, approval or production cache key changes.
- Positions move by at most 0.023 mm. Against Blender's positions, 14 of the 16 rig exports are within 0.01 mm; the other
  two are at 0.0121 and 0.0227 mm, where Blender's own linear and dual quaternion results differ by as much on vertices
  with one influence (ADR-016, amendment, per body).
- C10 in the mirror: no check changes (DQS alone 326, default stack 379 of 384). C5 in the Part II gate: 89 of 91 instead
  of 90 of 91. The e2e-03 `reach` collar is one vertex from its limit and fails again; with the old code it failed as
  well in 11 of 12 runs with the bones moved by up to 0.001 mm (docs/deformation/PART2_INTEGRATION.md).
- Contract 2.0.0: the exported type `BoneDualQuaternions` has other fields; `motion` and `character-detail` depend on
  `^2.0.0`. `quatFromMat4Blender` and `orthogonalizeKeepY` are gone; they were not exported from the engine's entry.
- Tests: new `tests/deformation-skinning.test.ts` (35). The two press-apart tests of `tests/deformation-contact4.test.ts`
  count triangle pairs deeper than 0.01 mm: on their mirror-symmetric fixture a part of the raw pairs only graze and
  appear or vanish with the last bit of a position, with the old skinning too.

### Character detail engine 0.4.0: hair at rest on the body, no jolt spike, smooth hood release

Validation only: no film, approval or production cache key changes. The contract goes to 2.3.0 (new exports only:
`AIR_DRAG`, `ARM_RULES`, `ArmJoints`, `GROOVE`, `IN_BODY`, `PACE`, `PULL_SPEED`, `REST`, `armCapsules`,
`armJointsFromRest`, `HairRelease`, `BodyCollider`, `CarriedCollider`, `colliderToLocal`, `hemHeight`, `hemOn`,
`openBottom`, `radialAxes`, `sequenceBody`, `trunkSurface`).

- **Hair dynamics 1.8.0** mends the defects below at their causes; `rest`, `grooves`, `fallSpeed`, `pullSpeed`,
  `ftlVelocity` and `release` select the old way one by one, 1.7.0 as a whole cannot be selected any more. The 1.2.0
  and 1.3.0 presets give the same results as before on the same collision version; collision 1.6.0 changes them where a
  one-frame jolt puts points into a head or torso below its lowest grid row.
  - A strand at rest is held while the head and the body stay within a small tolerance. Before, an afro strand in a
    helmet crept for 104 frames and then slipped 4.0 mm in one, and a braid in a hood cycled at up to 0.97 mm a frame
    for ever. Every still case of the carry-over matrix now moves 0, also under a head that sways by 0.2 mm, and two
    seconds after the head has stopped all hair is held, in the hood of the commands too. Under a figure that breathes
    and looks about, and when a still head moves again, the hair moves at a share of its pace (`PACE`): no lock jumps.
  - The hair of a moving head lies on the measured torso, on the upper arms and on the foot of the neck; it moved
    through the chest, the back and the shoulders before. `npm run detail -- hair-sequence` therefore needs the body
    export (`--body`).
  - Worn equipment is a body the hair lies on: `body_export.py` 1.1.0 exports a pack whole (1.0.0 cut it to its lid,
    and long hair that lay on the lid dropped by 146 mm in a frame). A body export of a character with a pack has to be
    made again. The trunk follows the body down to where the export ends.
  - Hair that lies on the body no longer trembles under a head that is never quite still: the pull towards a rest place
    in the body fades over 20 mm of depth instead of switching.
  - The hem of a hood stays on the body when the head turns. A head pitched back 40° swept it through the back and
    pulled long hair up to 391 mm in a frame; now at most 45 mm. Under a nod hair near that hem slides: at most 2.0 mm
    a frame under ±1°.
  - A point caught between two colliders is solved on the line where they meet, and stays where it was if there is no
    room. After a jolt of 30° to 90° in one frame the segment error is at most 0.1 % without an item and in the hood of
    the CLI and 0.5 % in a hood that presses into the head (100 guides, 1.7.0: up to 67, 35 and 129 %).
  - The air brakes fast hair, the pull towards the rest has a speed limit and the length correction no longer puts
    energy in (estimates: loose hair falls and goes back at 1 m/s). The same 1 m/s bounds what contacts and segment
    lengths make of a move; without it a lock went 79 mm in one frame of a nod of 6.5° and 82 mm in one of 22° (now 12
    and 15). Over 24 motions of the head on the neck (long hair, three heads) the largest move after the head has
    stopped falls from 231 to 33 mm a frame. Single locks still slip off the shoulder late, and after the 70°
    `head-turn` long hair still moves 25 to 33 mm a frame at frame 49 (the criterion was 5 mm).
  - A hood that goes up takes the hair in front of its opening in through that opening. The tail of an afro strand at
    the front hairline went through the front of the hood in one frame (e2e-03, 100 guides: 36.9 mm with 1.7.0, now
    8.0), and what the closing wall puts inside goes at 0.2 m/s where it can (`TAKE_IN.speed`).
  - The axes of the head frames are made orthonormal first. With the rounded axes of an export every carry of a held
    strand stretched it a little; the results of the 1.2.0 and 1.3.0 presets change with such frames, by rounding.
  - A hood that goes down and a helmet that comes off release the hair over 15 frames instead of restarting it: at most
    0.6 mm a frame for long hair and 4.1 mm for an afro, less than going up (52.7 and 36.2 mm before); one item can be
    changed for another without a jump.
- **Collision 1.6.0**: a radial surface is continuous at its lowest grid row (it jumped by up to 173 mm on the head and
  225.5 mm on the torso). Every groom measured is bit-identical (groom 1.4.2).
- **Representations 1.5.1**: a child strand that has to leave the body leaves it beside its guide. The projection along
  the ray from the trunk's centre threw children up to 95 mm away from their guides along the chest and back again (84
  mm in a frame in which no guide moved more than 47; now 49). The two ways are mixed by a continuous share, so that a
  child does not jump from one to the other while its guide stands.
- **`--hood ellipsoid` is retired** (`hair-sequence`, `hair-export`): that hood cut into the head (skin up to 38.5 mm
  outside it). `--contain hood` builds the hood from the head surface and the body.
- **Diagonal gazes**: `head_export.py` 1.4.0 poses the four of them, and the check `eyes.diagonal-gaze` says NOT TESTED
  for an export without them. The three e2e heads were rebuilt with `face-eye-oral@1.4.0`: every diagonal reaches its
  angles, new skin contacts at the lids make 10 of the 12 PARTIAL, and the eye width of e2e-03 stays FAIL (21.33 mm,
  provisional 22–38 mm).
- `detail_views.py` 1.8.0 can turn the head on the neck; a head turn and a hood going up and down were rendered and
  looked at by an agent (docs/character-detail/VISUAL_VALIDATION.md, close-out). No person has judged the moving hair.
- The gated glTF test on a dressed body works for a character without hair (`tests/gltf-import.test.ts`).

### Queue and run options: leftovers of the deep review of pull request 7

- **`fae queue run` names the jobs it cannot settle.** A job recorded running by a queue runner of another PID namespace
  (a container restarted with its `output/`) can never be checked from here and stays running. `queue run` said "queue
  empty"; it now names each such job, its runner, and how to settle it (`fae queue cancel`, then add it again).
- **`--force=<shots>` refuses shots the spec does not have**, as `--shot` does. Before, a typo (`--force=s05`) forced
  nothing and the run still ended `stopped`.
- The 18 findings of that review were checked again at `3027035`: all are fixed. A project id that is a path now has a
  regression test on `runPipeline` as well.

### Graphify review of pull request 19 (3c4d82f), which arrived after the merge

- **Versions registered in another output directory can be approved and delivered** (P19-3). `fae catalogue verify`
  looked for a version in the output directory it was registered in, while `fae approve` and `fae deliver` looked only
  in the current one and refused the same version as "not present". Both now use the recorded directory
  (`outputRootOf`); a delivery package is still made in the current output directory.
- **Pruning and `fae clean` leave the versions of another output directory alone** (same cause, found while fixing it).
  They counted its drafts towards the ones to keep and marked them not present, although their files stayed on disk.
- The other two findings are false positives (P19-1, P19-2; evidence in `docs/reviews/GRAPHIFY_LEDGER.md`).

### Part VI clean-up: code nothing calls

- The stages a run can stop after are listed once: `prepare.ts` uses `canStopAfter` of `lifecycle.ts` (W18 in
  `docs/architecture/CROSS_STAGE_WEAKNESSES.md`). `--shot` without a stop is refused as before.
- Removed, because nothing in the code, tests, scripts, docs, CI or configuration used them: `tryUpdateRecordsSync`,
  `isScriptApproved`, `timelineOf`, the version-1 `FrameManifest` type, `knownFingerprints`, `linearToSrgb`,
  `lookArtifactKey`, `scaleDeviation`, `smoothScalar` and `wallRotY`. No behaviour changes.

### Part VI documentation package (work package 11)

Stage III Part VI (global stage 4): the packages on the integration branch that had no entry here yet (WP1, X14, X17,
X18, X19 and the draft of X20), and the documentation package itself.

- **X14, X17, X18, X19 and the draft of X20 are now included.** The "Not included" bullet of "Stage III Part VI: what
  stays off, and what this release does not include yet" below is history for them, and its "Off by default" bullet
  no longer holds for the continuity check and the character production contract, which X17 wires into every run.
  Still to come: the final X20 record (E1–E8 at the final head), the activation of frame persistence and version
  0.17.0; `package.json` stays 0.16.0.

- **Pipeline seams (WP1, [ADR-044](docs/production/adr/ADR-044-pipeline-seams.md); merged to `main` before this
  release without an entry here).** The runner is an orchestrator: its stages are modules in `src/pipeline/stages/`
  (prepare, preflight, render, audio, compose, qc, register) that share one `RunContext`
  (`src/pipeline/run-context.ts`, with `STAGES`: validate, script-approval, preflight, runtime, framing, render, audio,
  captions, compose, qc, register, film-approval). The CLI commands are modules in `src/cli/commands/`, discovered by
  `src/cli/main.ts`, with their shared helpers in `src/cli/command.ts`. `production.json` and the catalogue are written
  atomically through `updateRecords`/`updateRecordsSync` under one record lock per production (since the internal
  review below, the directory `.fae-record-lock-<uid>` in the production's own directory; WP1 had put it in the system
  temporary directory). Directory locks record the owner's boot (`bootId`) and role (`cli` or `queue`), so a lock from
  before a reboot counts as ended. Fix: after a permanent shot failure the render workers start no new shot, and the
  stage settles only after every render in flight.
- **Renderer record on Blender 5.0.1 (X14):** [docs/production/RENDERERS.md](docs/production/RENDERERS.md) closes the
  renderer evaluation (the production backend, each backend's role, what must match and what may differ, costs, the
  effects worth their cost, limits), with six contact sheets in `docs/production/renderers/`;
  `tests/renderers-record.test.ts` holds it to the comparison suite's properties, `config/parity-known.json`, the
  benchmark history and the sheets. Fixed: a one-shot `cycles-sampling` or `cycles-temporal` run and `colorcheck`
  without a frame exited 1 at the sheet, because ffmpeg's `vstack` refuses one input; `stackArgs`
  (`src/lib/media/ffmpeg.ts`) copies a single image (test `tests/image-stack.test.ts`). Parity: three
  `headLuminanceRatio` gaps of `testbed-hybrid-control` are re-recorded on 5.0.1 with their cause (S02 total 2.5, S02
  renderer 2.398, S01 renderer 1.617; run `20261218-214709`); the limits are unchanged.
- **Integration of X14 with the guards (three test-only commits `e8921f4`, `0c79846`, `34b97f8`):** in
  `tests/architecture-production.test.ts` a run module must be loaded by a value import, and only a module of types in
  a role folder (today `src/pipeline/transports/types.ts`) may be reached through type imports alone; a stale
  `TEST_DATA_READS` row says whether the file stopped reading the fixture or no production loads it any more.
- **Run wiring (X17).** The render stage prepares the cast once per run (`prepareCharacters`) and writes the record to
  `runs/<runId>/characters.json`; QC takes the models from that preparation and never prepares again. Preflight adds
  `characters.contract` and `characters.detail` (an error for ARCHIVE 001–003 with `FAE_CHARACTER_DETAIL=validation`).
  QC adds `character-contract` and `continuity` to every run and `character-detail-plan` with
  `FAE_CHARACTER_DETAIL=validation` (`src/pipeline/character-qc.ts`); each is `pass` or `fail`, never `warn`. The
  upstream engines of the character contract are derived from the manifests' `activation`. `src/cli/character.ts`
  gains `contract <project>` and `plan <project> [--shot S] [--run=<runId>]`. `cameraContinuity` and `alphaStats`
  stay report-only.
- **Architecture guards (X18):** `tests/architecture-production.test.ts` (what a production loads: validation-only
  engines only through their manifests, every `src/pipeline` module classified as run, command or harness, the Python
  edges between engines), `tests/engine-surface.test.ts` with `tests/fixtures/engine-surface.json` (an engine's public
  exports change only with its contract version), `tests/data-formats.test.ts` with
  `docs/architecture/data-formats.json` (every `fae.*/<n>` format id with its owner, writers and readers) and
  `tests/env-registry.test.ts` (every `FAE_*` name the code reads is registered or listed with its reason). Boundary
  repair: `makehumanRoot` moved to `src/pipeline/makehuman.ts`, so preflight no longer loads `appearance.ts`.
- **Architecture overview, draft (X20):** `npx tsx src/cli/architecture-map.ts --write` generates
  `docs/architecture/architecture-map.json` (`fae.architecture-map/1`) and the dependency diagram of
  [docs/architecture/FAE_ARCHITECTURE.md](docs/architecture/FAE_ARCHITECTURE.md); `--check` and
  `tests/architecture-map.test.ts` fail when a committed copy is out of date.
  [docs/architecture/CROSS_STAGE_ACCEPTANCE.md](docs/architecture/CROSS_STAGE_ACCEPTANCE.md) lists E1–E8 and the
  acceptance rows with their commands; every result is still "pending: final head".
- **Renderer record re-baselined at a92e2de (X20).** Two fingerprints that
  [RENDERERS.md](docs/production/RENDERERS.md) §10.2 compares had moved since X14: the runtime bundle to
  `aea9bf3649d1a0ef` (the vite 8.4.4 / rolldown 1.5.0 update; the bundle's source did not change) and
  `cyclesSourceHash` to `7890af2b41cff3ef` (`f903f9d`); the Cycles asset pins stayed `9121b649cfd1be7c`. So M1–M5 ran
  again: `renderer-compare.ts --quick` without `--reuse`, run `20261221-035706`, 191 min, load 9.13 → 3.91. Exit code
  0; every property of §3 has the status of X14's suite run; both parity runs are *acceptable* with all ten gaps
  *known* (four S02 values moved in the third decimal); the reference check matches 12 of 12 scenes. The value moves
  trace to identity models and Blender scene builds made afresh, which are not byte-identical from build to build, not
  to the code. M5's frames cost more on a loaded 2.10 GHz host (Cycles sums +38 % and +42 %) with byte-identical
  contracts and pixel-identical Cycles frames for S01, S04 and S05, so M5's 5.0.1 cost table stays. RENDERERS.md §3,
  §4.1 (an X20 column), §4.2, §5, §9, §10.1 and §10.2, [PERFORMANCE.md](docs/PERFORMANCE.md),
  [RENDER_BASELINE.md](docs/RENDER_BASELINE.md), [REFERENCE_SCENES.md](docs/REFERENCE_SCENES.md) and
  [SCENARIOS.md](docs/production/SCENARIOS.md) §11 and §15 record it; `docs/benchmarks/history.jsonl` gains the five
  history lines of the suite and its steps; `tests/renderers-record.test.ts` checks the X20 column against them and the
  §10.2 *Value* column against the suite run that §3 cites. Sheet descriptions are agent inspection, not the owner's
  acceptance.
- **Scenario evidence A–F (X19):** [docs/production/SCENARIOS.md](docs/production/SCENARIOS.md) records scenario runs
  R0–R4 on scratch copies of seven testbeds (preview, draft and high tiers; no ARCHIVE film and no final-tier film),
  with six contact sheets in `docs/production/scenarios/` and the Part VI visual evidence register
  `docs/production/evidence/part6-visual-evidence.json` (V001–V013: every image with its run, what it shows and its
  defects; every verdict is agent inspection, none is the owner's acceptance). The only narrated film,
  `testbed-production-film`, uses Kokoro-82M, a synthetic voice; the other films are silent, and no recorded narration
  was used. The findings that stay open are in [docs/KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md).
- **Run journal: progress.json shows the frames of a render again (X19, `990d8c8`).** Scenario run R2 found
  `runs/<runId>/progress.json` at 0 frames for a whole Cycles render while the frames came in, so `fae status` showed
  no render progress. The run's heartbeat writes progress.json every 2 s, forced, and that reset the journal's shared
  2-s clock that the render stage's frame writes were throttled on. The render stage now keeps its own clock (still at
  most one frame write every 2 s, and every job transition). Display only: no decision reads progress.json. New case
  in `tests/render-stage.test.ts`.
- **Cycles: full-shot renders of a set with export notes no longer stop at frame 0 (X19, `f903f9d`).**
  `render_contract.py` reused the frame-count name `n` in the loops that log the set's export notes, so on a set with
  notes (the lab interior) every full-shot Cycles render failed at frame 0 with "TypeError: 'str' object cannot be
  interpreted as an integer"; the loops use `note`. `tests/cycles-contract-scope.test.ts` checks with Python's `ast`
  module that a name bound to the contract's frame count has one binding in its scope (skipped without python3). The
  change moves `cyclesSourceHash` to `7890af2b41cff3ef`, so cached Cycles shots render again; the cycles engine is
  0.8.3.
- **QC `cycles-identity` compares a Cycles-built identity with the definition the cast member is drawn as (X19,
  `37c6aac`).** The check compared with the library character, so a cast member with a generated body
  (drawn from `castCharacter`) failed QC on every Cycles shot although the build was right; it now uses
  `castCharacter(spec, c.cast)`, generated bodies pass, and the drift message names the expected hash. Case in
  `tests/cycles.test.ts`; this fixes X17's F3.
- **What X19 measured, in the shared documents.** The Cycles draft row of `config/render-benchmarks.json` (read by
  `fae estimate`) is X19's Blender 5.0.1 figure from run R2: 7.86 s/frame frame-weighted (S03 8.64, S02 6.93) and a
  scene build of 254.2 s, on a shared machine, not an isolated benchmark; its source text keeps the Blender 4.5.17
  figure (4.71 s/frame, 2026-12-04). [docs/KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md) adds the findings that stay
  open (the emergency rig's key above the ceiling in Cycles, the Cycles tablet carry angle, suit and body
  interpenetration at high) and no longer lists `cycles-identity` for a mixed generated-body cast member.
  [docs/TESTING.md](docs/TESTING.md) lists the new test file and cases;
  [GENERATED_BODIES_IN_PRODUCTION.md](docs/character-system/GENERATED_BODIES_IN_PRODUCTION.md) says that in R2g only
  the operator's body fails C10 (security passes 24 of 24); [RENDERERS.md](docs/production/RENDERERS.md) §10.2 notes
  the fingerprints that moved since M1–M5 (not a re-baseline; M1–M5 are due again at the final head).
- **The engine-surface fixture and the architecture map record the audio contract 1.1.0 from pull request 18
  (`a45e465`).** That commit raised the audio engine's contract to 1.1.0 and exported `VoiceRecordings` and
  `voiceRecordings`, but `tests/fixtures/engine-surface.json` and `docs/architecture/architecture-map.json` still had
  the audio contract 1.0.0, so `tests/engine-surface.test.ts` and `tests/architecture-map.test.ts` failed. The
  fixture's audio entry now has contract 1.1.0 with the two names, and the regenerated map changes only the audio
  contract.
- **`fae clean <id> outbox` reclaims a confirmed outbox delivery (`63ce59e`).** A staging directory
  `v<NNNN>-<target>-<6 hex>` belongs to the send whose `location.path` names it, and goes once that send, or the
  latest send of the version to the same target, is `automated` or `user-confirmed`; one that no send records stays.
  Before, no staging of WP10's transport matched a send, and none was reclaimed. Tests in `tests/clean.test.ts` and
  `tests/transports.test.ts`.
- **X19 follow-up fixes.** Defects the scenario evidence of X19 found (the open items of
  [docs/production/SCENARIOS.md](docs/production/SCENARIOS.md)), each fixed at its cause with a regression test that
  fails on the code before it:
  - **A generated body that did not exist is no longer logged as generated "because: forced".** The production run
    forces a generation when `body.blend` is missing, which it is for a body never generated; `generateBody` now logs
    `because: no earlier result` when there is no earlier result, and the caller's reason (`no body.blend beside it`)
    when there is one without `body.blend`. Log wording only. New case in `tests/body-generation-reuse.test.ts`.
  - **A failed render attempt's error keeps its end, where a Blender failure has its exception.** The attempt's log
    line (`shot render attempt failed`), its `events.jsonl` entry, the failed-frame record in `frames.json`, the
    render report's shot error, and in `production.json` the failed stage's `detail` and the run's transition reason
    kept the first 500 characters; a Blender failure message ends with its exception after
    the traceback (X19's R2g: 764 characters, the `TypeError` 229 from the end), so none of them had it. They now keep
    the start and the end within the same 500 characters, cut between words and joined by ` … ` (`headAndTail` in
    `src/core/paths.ts`, beside `outputTail`; a path is not cut in two, unless its own name holds whitespace or a
    delimiter). A word is cut inside only when it holds no path and its edge is more than half a part's room away, so a
    message with no whitespace (a long token, JSON) keeps its start and its end too (a token with a `/` in it, such as
    base64 or a URL, only since the X19 follow-up review fixes below). The longer records keep their first characters as before (`jobs.json` 2000, the run's `error` in `production.json` 1000). New cases in
    `tests/local-paths.test.ts`, `tests/frames.test.ts`, `tests/render-stage.test.ts`, `tests/render-report.test.ts`
    and `tests/run-status.test.ts`.
  - **The render report counts the frames a backend discarded, and the progress line counts the frames a resume
    keeps.** After a kill of the runner an orphaned Blender wrote one more frame that no record names; the resume
    deleted it (`cycles resume … discarded 1`) but the report said `framesDiscarded 0`, because it took the plan's
    count, which sees recorded frames only. Both backends now return the frame files they deleted when they prepared a
    shot's frames (`ShotFrameSet.discarded`: unrecorded, damaged, of other inputs, or kept frames a tier that cannot
    resume renders again), and the report uses that count for a shot rendered in the run (the plan's for any other).
    The progress line's `overall` left out the frames a resume kept from an earlier run, so a resumed render ended
    short of its total by the kept frames and its ETA counted the kept frames as still to do; they now count as done from the
    start, and the ETA's rate is the frames this run rendered. Cycles engine 0.8.4 (the result's `frameSet.discarded`;
    contract, pixels and cache key unchanged). New cases in `tests/render-report.test.ts`,
    `tests/render-stage.test.ts`, `tests/cycles-frames.test.ts` and `tests/shot-render-frames.test.ts`. Scenario G's
    kill case (`tests/scenario-g-recovery.test.ts`, case 2) expected `framesDiscarded 0` for the frame files its resume
    deletes; it now expects their number. The full check at the integration head caught it: the case got 1 there.
  - **A run that `fae cancel` ends says `cancelled` in its journal too.** `fae cancel` writes the cancel request and
    sends SIGTERM; the signal handler recorded the run `cancelled` in `production.json` and ended the process before the
    scheduler saw any abort, so `jobs.json` kept the render job `running`, `events.jsonl` ended at `ready → running`,
    `progress.json` still said `status: running` with the render stage running, and `production.json`'s stages map kept
    the stage `running`. While its jobs run, the render stage now holds a synchronous exit hook (run by the handler
    before it records the run, and given its reason) that records every unfinished job as the abort would have
    (`cancelled` with a cancel request, else `interrupted`) in the three files; the handler marks the stage in flight
    `failed` with the reason, as an abort that reaches the stage does, and writes the heartbeat once more (`status` the
    run's end, `stage: null`). New cases in `tests/render-stage.test.ts`, `tests/run-lifecycle.test.ts` and
    `tests/run-status.test.ts`.
  - **A catalogue version's and a delivery package's QC report hold no local path.** They were copies of
    `qc/report.json` and `report.md` as QC wrote them: the film's and the previews' absolute local paths three times in
    the JSON and the film's once in the Markdown, and the GitHub artifact transport uploads `qc-report.json` even from a
    public repository. `writePackagedQcReport` (`src/pipeline/deliver.ts`) now writes them into the version directory
    (and batch 1's package of the last film) naming the film by its file name there and each preview by its file name,
    with `withoutLocalPaths` over every other text of the report (the check details, and paths in the checks' data such
    as the continuity check's resolution file) and over the Markdown; `qc/report.json` keeps the absolute paths (the
    delivery of the last film checks the film it names). Versions registered before keep their reports. New cases in
    `tests/deliver-version.test.ts` and `tests/deliver.test.ts`.
  - **`fae catalogue verify` looks for a version's files where it was registered.** With two output directories on
    one projects tree (X19's R1 in `out/`, its repeat in `out-repeat/`), verify from either found the other's versions
    not present and wrote their `present` flags false, although each entry records its `outputRoot`. It now resolves
    each version in its recorded output directory when that is a directory inside the checkout (`outputRootOf`), else
    in this run's as before (no `outputRoot`, `$FAE_OUTPUT_DIR`, a directory that is not there), and says so (`(in
    <root>, where it was registered)`). A cached re-run that registers a new version of byte-identical files is the
    catalogue's design (ADR-040: versions are runs' results, not distinct byte strings), now noted there with X19's
    case. New case in `tests/catalogue.test.ts`.
  - **A Blender ends with the runner that started it, also after `kill -9`.** A SIGKILL runs no exit handler, so the
    Cycles Blender of X19's killed run lived on, re-parented to pid 1, for 7–10 s and wrote one frame no record names.
    On Linux `runBlender` now starts Blender through util-linux `setpriv --pdeathsig KILL`, which sets the parent-death
    signal and then executes Blender in its place, so the kernel kills it with the process that started it; without
    `setpriv` Blender is started directly, as before. Measured with the production Blender (5.0.1) on a draft
    contract: after a `kill -9` of the process running `render_contract.py`, Blender lived 1346 ms and drew one more
    frame before, at most 5 ms and none after (two runs); the frames both drew have the same pictures. Cycles engine
    0.8.5 (contract, Blender-side sources and cache key unchanged). New case in `tests/cycles-abort.test.ts`.
- **Scenario H follow-up fixes.** What the 2026-12-21 run of
  [docs/production/SCENARIO_H.md](docs/production/SCENARIO_H.md) found. Each code fix has a regression test that fails
  on the code before it:
  - **A film with no narration says it has none.** A spec with no narration line, produced at final with Kokoro, was
    given a blocking `narration-scratch` downgrade ("kokoro → kokoro (no voice) (the narration fell back to a scratch
    voice)"). Its package's limitations, README and the catalogue's version line also called Kokoro a scratch voice.
    No voice was made at all. `whyNoNarration` and `narrationSummary` (`src/pipeline/production.ts`) now name a film
    with no narration line, or one made with `--audio none`. `downgradesOf` gives such a film no `narration-scratch`.
    The limitations say "The film has no narration: …". The README, `fae catalogue show` and the audio stage's log
    say the same. Decision: a film with no narration is **not** production-ready. Its one blocker is QC's `narration`
    check ("film has no narration", a blocking WARN since Narration v2): the series is a narrated documentary, and
    narration is a readiness gate (docs/AUDIO.md). Flite is still never narration-ready, and Kokoro is still labelled
    synthetic. No engine version changes: the QC engine is unchanged, and the pipeline has no manifest. New cases in
    `tests/downgrades.test.ts`, `tests/deliver.test.ts` (unit and package), `tests/catalogue.test.ts` and
    `tests/compose-stage.test.ts` (the audio stage's log).
  - **`--narration kokoro` with another provider's voice stops before the render.** `--narration` overrides the
    provider only (`prepare.ts` keeps the spec's `voice.voice`). A spec with narration lines and a flite voice such as
    `slt` would pass the preflight and then fail in the audio stage, after the render: Kokoro refuses a voice it does
    not have. The preflight's `audio.narration` is now an error naming the voice and the remedy. A spec with no
    narration line, or a Kokoro voice, is not affected. New case in `tests/preflight.test.ts`.
  - **Runbook.** F1 sets `voice.voice` to `af_heart` as well as `voice.provider` to `kokoro`. A voice belongs to its
    provider. The validator's `unknown Kokoro voice "slt"` is right and early: the spec format has no default voice,
    and the composer writes provider and voice together. This is not a code change. Step 4 sends `manifest.json`
    last, after the film, as the CLI's next steps already say (ADR-041 stages it). It is not media: it lets the person
    check a downloaded copy (`fae catalogue verify-file … --manifest=`), and the pass conditions do not depend on it.
    The CLI and ADR-041 agree, so no code changes. T-local applies F1 before `--narration kokoro`. The results table
    is updated for the 2026-12-21 run: the final v2 was sent and recorded `sent`.
  - **Scenario H is PASS for `claude-file`.** The owner played the final v2 in the Claude app (5 seconds; the poster
    matches), and `fae catalogue confirm --by=owner` recorded the delivery `user-confirmed`. The film is a testbed
    with a stand-in figure and no narration: this passes the transport, not a film. `local` and `claude-artifact`
    stay NOT TESTED; `github-artifact` is not run yet.
- **X19 follow-up review fixes.** A read-only review of the X19 follow-up fixes (at `a92e2de`) found these. Each code
  fix has a regression test that fails on the code before it:
  - **A long token with a `/` in it keeps its start and its end.** `headAndTail` left out whole any long word with a
    `/` or `\` in it, taking it for a path: a 688-character base64 token kept only ` … `, `Error: invalid payload
    <token>` lost its end, and a long URL kept only the text before it. A word now holds a path only where
    `withoutLocalPaths` could find one: a separator at its start, or after `:`, `=`, `file://`, a drive letter or a
    colour code, but not the `//` after a URL's scheme, any scheme (`https://`, also one that ends in a digit, such
    as `s3://`). Such a word is still left out whole. New case in `tests/local-paths.test.ts`.
  - **A cut never splits a character.** A cut inside a long word could fall between the two halves of a surrogate pair
    (an emoji), and each half alone is written as U+FFFD in a UTF-8 log line or record. The cut now moves by one. New
    case in `tests/local-paths.test.ts`.
  - **A path whose own name holds whitespace or a delimiter can be cut there.** `headAndTail` cuts at a quote, a
    bracket, `=`, `;`, `,` or `|` as it does at whitespace. This is now documented, not changed: text for a committed
    record is relocated (`withoutLocalPaths`) before it is cut, as the runner does for `production.json`.
  - **The signal handler keeps the end of a long reason in the stage's detail.** When `fae cancel --reason` (not
    capped) gave a reason longer than 500 characters, the failed stage's `detail` in `production.json` kept its first
    500 characters and lost `: interrupted by SIGTERM`. It now uses `headAndTail`, as a stage that fails does. New case
    in `tests/run-status.test.ts`.
  - **A packaged QC report relocates its data's keys, and names the film only by its whole path.**
    `writePackagedQcReport` relocated the values of a check's data but not its keys, and replaced the film's path as a
    substring, so `<film>.partial` was named as if it were the packaged film. Keys are now relocated too, and the
    film's path is replaced only where it is whole (`replacePath` in `src/core/paths.ts`, with the boundaries of
    `withoutLocalPaths`). No QC check keys its data by a path today. New case in `tests/deliver.test.ts`.
  - **`fae catalogue verify` does not follow a link out of the checkout.** `outputRootOf` tested "inside the checkout"
    on the recorded name only, so a link in the checkout to a directory outside it was honoured, and verify read (and
    set `present` for) files there. It now compares the real paths too (ADR-040). New case in
    `tests/catalogue.test.ts`.
  - **W27** names `deliverLastFilm` for the comparison of the QC report's path, not a line number that had moved.
- **Engine versions** (the bumps the WP2–WP10 section left to this package; contracts unchanged): story 2.6.0, render
  2.6.0, editing 1.3.0, qc 2.5.0, cycles 0.8.2, cycles 0.8.3 for X19's adapter fix (`f903f9d`), and cycles 0.8.4 and
  0.8.5 for the X19 follow-up fixes O3 and O1. Each engine's
  changelog in `docs/engines/<id>.md` says what its version covers; `npm run fae -- engines` prints them.
- **Documentation (WP11).** The skills follow the run as it is now: the stages with preflight and register,
  `render-config.json` and its downgrades, `characters.json`, the catalogue and its versions, `fae cancel`,
  `fae resume`, `fae clean`, delivery by version with its retrieval states, the new QC and preflight checks, the
  production plan, continuity (what fails and what is only listed for review), `renderer-compare --quick` (parity,
  lookref, the reference-library check and the baseline; `--full` adds `cycles-temporal` and `colorcheck`), which
  Blender tests `scripts/blender-validation.mjs` runs and which it does not, and the `new-production@1.2.0` defaults
  (options A–H). The quality-control and character-animation skills name decisions by their qualified ids (S1-D2,
  S1-D6, S2-D7). The environment variables the code reads are registered in `ENV_VARS` (`FAE_BUILD_CACHE`,
  `FAE_PHYSICS_CACHE`, `FAE_MAKEHUMAN_DIR` and the run modes `FAE_DEFORMATION`, `FAE_MOTION`, `FAE_CHARACTER_DETAIL`,
  `FAE_GARMENT_PHYSICS`), and `tests/env-example.test.ts` checks that `.env.example` has one entry for each.
  `docs/production/` has an index ([README.md](docs/production/README.md)) and a decision-record register
  ([adr/README.md](docs/production/adr/README.md)), so `tests/docs.test.ts` no longer exempts the folder from its
  reachability check (`REACHABILITY_EXEMPT` is empty). The deformation, physics and motion documents say how ADR-048
  switches their engines; `docs/deformation/CACHE.md` says that `stableJson` is now the lenient encoding of
  `src/core/canonical.ts` (ADR-049); `docs/character-system/DETERMINISM_AND_RECOVERY.md` names the current body
  provider `mh-skeletal@1.5.0`. The benchmark, rendering, performance, render-baseline, temporal-quality,
  reference-scene and Blender-environment documents point to the 5.0.1 figures of `docs/production/RENDERERS.md` and
  keep their 4.5.17 tables as history. The header of `tests/shot-render-frames.test.ts` names the functions it covers
  and the CI job that runs its Chromium case.
- **Scenario G, the WP11 gate of kept frames (`tests/scenario-g-recovery.test.ts`,
  [ADR-037](docs/production/adr/ADR-037-frame-persistence.md)).** On scratch copies of `testbed-temporal-reference` at
  draft with `--frames png` (under `output/_scratch/scenario-g-*`, as the design sets), a run aborted in process once
  frame 37 of S02 is drawn (the records before it are flushed first, so the 37th reaches the disk only by the flush on
  the abort), and a `fae produce` process killed with SIGKILL while S02 renders, are reconciled as `interrupted`; their
  resume keeps S01 cached, reuses the recorded frames of S02 (37 after the abort; at least k − 8 of the k files the kill
  left) once the overlap canary matched, and makes a film whose framemd5 equals an uninterrupted run's. A lens edit of
  S02 discards its kept frames and logs the KeyDiff. It needs Chromium and ffmpeg's flite filter and takes 10 to 13
  minutes, so it is in the heavy tier and runs locally only, not in CI (`CHROMIUM_CI_EXCLUDED` in
  `tests/ci-workflow.test.ts`). Four local runs passed (581 to 783 s); in the last two the kill lost one record (38
  files, 37 recorded and reused). No production code changed.
- **Activation of kept frames (WP11 items 1 and 2, [ADR-037](docs/production/adr/ADR-037-frame-persistence.md),
  amendment 2026-12-20): no tier is switched on.** `frames.persist` in `config/render.json` stays `none` for draft,
  preview, high and final, and brief §8.1 stays PARTIAL for all four Three.js tiers. On scratch copies of ARCHIVE 001
  S07 (draft, preview, final) and ARCHIVE 002 S01 (final), the intermediate of a `--frames png` render never equalled
  the streamed one (draft `84db4ef5…` against `a1afe9a8…`, preview `498ee675…` against `f83ea8c9…`, final
  `52002cc9…` against `b85187e6…` and `492c18ba…` against `7a691623…`), though each was reproducible. The frames are
  the same: piped through the streamed command, the kept PNGs give the streamed sha256 exactly. The difference is the
  encoder's: on an AVX-512 CPU the encode from kept frames turns x264's AVX-512 code off and the streamed encode does
  not. Overhead: draft +2.7 %, preview +0.1 % (three interleaved runs each), final +20.6 % and +21.7 % (one run each,
  confounded by load and a frame-copy watcher). ARCHIVE 003 and the high tier were not run. The gates pass at
  `23ec377`: `encode-equivalence` 15 of 15, `frame-seek-determinism` 2 of 2 (draft and final),
  `scenario-g-recovery` 4 of 4, `qc-verdict-stability` 2 of 2, `render-stage-parity` 1 of 1. The shot keys are
  unchanged (the key gate's output equals its reference). Documentation only:
  [KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md) (kept frames), [CONFIGURATION.md](docs/CONFIGURATION.md) and
  [PART6_DECISIONS.md](docs/engine-evaluation/PART6_DECISIONS.md) (P6-O3) say so, and so do the comments of
  `config/render.json` (`$comment`, which the parsed configuration drops) and of `RenderConfig.frames`; ADR-037's
  amendment lists the eight intermediates' full sha256 values.
- **The streamed Three.js encode uses the arguments of the encode from kept frames (render 2.6.1,
  [ADR-037](docs/production/adr/ADR-037-frame-persistence.md), amendment 2026-12-21).** The first way forward of the
  activation record above: `deterministicIntermediateArgs` (`src/lib/media/encode-frames.ts`) gives the x264
  arguments of both Three.js encodes (`INTERMEDIATE_ARGS` with x264's threaded lookahead off and, on an AVX-512 CPU,
  its AVX-512 code off); `renderShot` streams with it and `encodeShotFromFrames` uses it by default. Cycles, its grade
  stage and `colorcheck` keep their arguments. The bytes of a streamed Three.js intermediate change on an AVX-512 CPU
  (before, they depended on what x264's memory held); the frames and the shot keys do not, so cached intermediates
  stay. Regression test: `tests/shot-render-frames.test.ts` ("--frames none streams with the arguments of the encode
  from kept frames"), which fails on the old `renderShot`. `tests/ffmpeg-pipe.test.ts` encodes its reference with the
  same arguments (with the old reference it failed under two of three heap fills). The activation check had not been
  run again on this code when this was written, and `frames.persist` stayed `none`; the next bullet records the second
  attempt, which switched every tier on.
- **Kept frames are on at every tier (WP11 item 2, second attempt,
  [ADR-037](docs/production/adr/ADR-037-frame-persistence.md), amendment 2026-12-21).** `frames.persist` in
  `config/render.json` is `png` for draft, preview, high and final, and brief §8.1 (frames → encode as the default) is
  PASS for all four Three.js tiers: a Three.js shot keeps its frames as PNG files, is encoded from them, and they are
  released once it verified (`retain: until-shot-verified`, unchanged). `--frames none` streams for one run and is
  recorded as the `frames-none` downgrade. Measured at `a52000f` (render 2.6.1) on scratch copies, 38 runs: at every
  tier the `--frames png` intermediate of ARCHIVE 001 S07, 002 S01 and 003 S01 has the sha256 of the streamed one (draft
  `84db4ef5…`, `1463ad23…`, `6d2c51f6…`; preview `498ee675…`, `5e1f64f9…`, `6e55855a…`; high `bb7226b1…`, `5d11161e…`,
  `02e07cdb…`; final `52002cc9…`, `492c18ba…`, `65a3e497…`; the full values are in the amendment). Overhead on ARCHIVE
  001: draft +3.7 % and preview −3.9 % (median of three interleaved runs per mode, within the 5 % rule), final +4.8 %
  (two pairs), high +12.0 % (one pair at unequal load; ARCHIVE 002 and 003 +3.5 % and +3.3 %); the design sets no limit
  for high and final. Kept sets per 102-frame shot: 28 to 51 MB at draft, 61 to 111 MB at preview, 128 to 243 MB at
  high, 218 to 420 MB at final, 83 to 90 % of the disk admission bound at most; the bound and `reserveMB` (2048) are
  unchanged, and every Three.js job is now admitted against the disk. After the flip, renders without `--frames` at
  draft and preview kept their frames and gave `84db4ef5…` and `498ee675…`. The schema defaults in `src/core/config.ts`
  stay `none`, so a configuration without the `frames` block still streams. Preview and high are not resume-capable
  (`FRAME_RESUME_CAPABLE`, unchanged): an interrupted shot there renders again from frame 0; draft and final resume from
  the last recorded frame. Shot keys are unchanged (the key gate's output equals its reference); the run record's
  `renderConfig.hash` changes with the setting. Tests pin the shipped setting and its effects:
  `tests/pipeline-seams.test.ts`, `tests/estimate-disk.test.ts`, `tests/shot-render-frames.test.ts`,
  `tests/render-stage.test.ts`, `tests/preflight.test.ts`, `tests/register-stage.test.ts`. With this the activation of
  frame persistence is no longer among what is still to come (the first bullet of this section), and these earlier
  statements that frame persistence stays off describe the state before this change and no longer hold: the first
  activation bullet above ("no tier is switched on"), the end of the render 2.6.1 bullet above, "Frame persistence
  stays off by default" in "Kept frames: the encode no longer depends on x264's uninitialized memory", "off by default"
  and "`none` on every quality tier" in the "Kept frames (WP4)" bullet of "Stage III Part VI: production orchestration
  (work packages 2 to 10)", and the "Off by default" bullet of "Stage III Part VI: what stays off, and what this release
  does not include yet" below. Documentation: [CONFIGURATION.md](docs/CONFIGURATION.md),
  [KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md), [PART6_DECISIONS.md](docs/engine-evaluation/PART6_DECISIONS.md) and
  the production README (P6-O3: the retention stays the recommended `until-shot-verified` until the owner decides),
  ADR-043 and ADR-044 (dated notes), the asset strategy, the render engine document, the roadmap, the README and the
  production-manager and quality-control skills.

### Graphify findings: lifecycle states, recurrence, coverage, verification and metrics

- `docs/reviews/GRAPHIFY_LEDGER.md` stays the only record of Graphify's findings; nothing in it was rewritten or
  renumbered. `scripts/lib/graphify-ledger.mjs` (pure, no dependency) reads it, and `npm run graphify` (`status`,
  `check`, `report`, `match`, `next-id`, `coverage`, `verify`; `scripts/graphify.mjs`) prints what it derives:
  - each finding's lifecycle state (DETECTED, TRIAGED, IN_PROGRESS, FIXED, VERIFIED, REOPENED, ACCEPTED_RISK,
    FALSE_POSITIVE), from its classification and its `Later:` notes; only IN_PROGRESS, VERIFIED and ACCEPTED_RISK are
    written, as a `State:` note (ledger rule 8). VERIFIED needs a regression test that exists and the commit it fails
    at, which `npm run graphify -- verify <id>` finds by running the test in a temporary worktree, or a later complete
    review of the same pull request; never a statement. Findings of pull requests 1 to 17 with a fix in the history
    and a quoted test found at HEAD stay VERIFIED without a note, frozen at the baseline `2183879`;
  - repeats as `DUPLICATE of`, `RECURRING of` (holds again after its fix: reopened) or `SIMILAR to` (rule 9), and
    claims, a finding with its repeats, counted once; from pull request 18 on, a new finding that matches an earlier
    one by file and symbol or claim words must be linked;
  - each review's `Coverage:` line (status, scope, files inspected and not, complete yes, no or unknown; a partial or
    unfinished review is never complete) and `Severity:` line (rule 10), now recorded for every review;
  - the "Metrics" section of the ledger, a generated block that `tests/graphify-ledger.test.ts` and
    `npm run graphify -- report --check` compare with the file: findings, claims and rows by state, open and
    high-risk claims, verified fixes by kind of evidence, coverage. Counts are read there, no longer typed by hand.
- The "Recurring claims" table has a new last column, Relation (`same claim` or `separate defects`): a one-time change
  of the table's shape. P15-4's Evidence has a Correction with its test title as renamed in `dfce8ea`.
- The format test moved into the library and `tests/graphify-ledger.test.ts` now checks every rule with a negative
  control, and the history from the baseline: every later ledger version is append-only, and no finding becomes
  VERIFIED without a note. "Open" is now defined by state (rule 7); on this ledger it lists the same findings as
  before.
- `npm run verify`: P3's reason and the Graphify verdict line add what the ledger records for HEAD (a recorded review
  with its coverage, or "no review of `<sha>` recorded", and the open claims). The verdict stays "not checked by this
  script (agent step)" and is never a pass.
- R10 of pull request 7 (a run cancelled during its render was recorded as failed) is fixed in `e591ed3`, with the
  review fixes of `2e5c6f9`, which this history holds: its row gets ``Later: FIXED_LATER in `e591ed3` ``, its two tests
  (`tests/cancel.test.ts`, `tests/run-status.test.ts`) pass at `59f5ab3`, and it leaves "Open". It reads FIXED, not
  VERIFIED: no run of its tests before the fix is recorded (both files came with the fix).
- Pull request 18 is the first to use the procedure. Its three Coverage lines were re-read against Graphify's check runs
  (gh GET); `npm run graphify -- match` finds no earlier claim for P18-1 to P18-7. `npm run graphify -- verify` ran
  each row's regression test before its fix and at `b31b640`: P18-1 to P18-6 failed before and passed after, so they
  read VERIFIED by a `State:` note that names the commit the test fails at. P18-7 stays FIXED: its defect is in the
  test file's own helper, so HEAD's copy of the test passes before the fix too.
- After three reviews of the extension: a `State:` note applies only from the states rule 8 allows, and `check`
  reports one that does not; while a finding is REOPENED or IN_PROGRESS only a `Later: FIXED_LATER in` note closes it,
  and a re-check that holds after a fix note or a VERIFIED note reopens it; a classification the ledger does not know
  reads DETECTED. Rule A is a named set (`RULE_A_BASELINE`, which a test derives again from `2183879`) and never covers
  a superseded or reopened finding; a claim whose recurrence is fixed reads FIXED, not VERIFIED by an older test.
  `check` also checks the commit of every note, a finding linked to one other as both the same defect and a look-alike,
  a recurrence at the commit of its note, a Severity entry against the row's own `(P<n>` and `(cleanup)`, a repeated
  Severity entry, Graphify's own "incomplete" flag, and rows under no recorded review; the global count names the
  reviews it leaves out. A quoted title start names a test only with 20 characters or more and one test.
  `graphify verify` refuses a working tree with uncommitted changes, reads a failure that never reached the code as
  inconclusive, prints the test names and a suggested Evidence line, and `--recheck` runs a VERIFIED row's noted tests
  again; `graphify coverage` reads a cancelled or timed-out run as failed and a running one as pending; `match` reads
  every file a row names and prints each row's relation; "Metrics" adds the rows linked by each relation.
- Merged with reviews 4 and 5 of pull request 18 (`98971f4`, `d273efd`): each gets its Coverage line (incremental,
  every changed file inspected, complete no, and Graphify's own coverage flag incomplete) and its Severity line (P18-8
  P3, P18-9 P3, P18-10 P2; P18-11 P2, P18-12 P2, P18-13 P3), and `check` asked for links that the rows now carry:
  P18-12 SIMILAR to P18-11, and P18-13 SIMILAR to both (the same function, another cause or claim).
- Merged with review 6 of pull request 18 (`0a66ef9`): its Coverage line (unfinished, incremental since `d273efd`, 14 of
  14 changed files inspected, complete no, and Graphify's own coverage flag incomplete) and its Severity line (P18-14 to
  P18-17 P2, as the check run's "4 P2 bugs" counts the four findings; its summary review called P18-17 a preexisting
  nit), and `check` asked for a link that the row now carries: P18-15 SIMILAR to P18-11, P18-12 and P18-13 (the same
  function, another claim). P18-14 to P18-16 read FALSE_POSITIVE and P18-17 FIXED (`94ea894`).
- `npm run graphify -- verify` ran on every finding of pull request 18 that read FIXED, at the merge `05fcf8f`: the
  regression tests of P18-9, P18-10, P18-11 and P18-17 failed at the commit before their fix, with the failure each
  finding names, and passed at `05fcf8f`, so those rows read VERIFIED by a `State:` note. P18-7 stays FIXED (HEAD's
  copy of its test file does not load before the fix, and the defect was in that file's own helper), and so do P18-12
  and P18-13, which name their tests without the file (P18-13's passes on the old code too); each row says why.
- After the review of that merge:
  - a note about another defect no longer counts as a fix of the row it is appended to. P18-2's "Later, at `8c71a93`"
    note named the Rapier follow-up's commits `d8a10d8` and `8c71a93` after "fixed in", so the library read them as
    fixes of the Jolt defect, and a repeat at a commit with `19711bb` but before those two read as a DUPLICATE, not
    RECURRING (rules 7 and 9). The new Evidence form `Correction: not a fix of this finding: <commit>` takes them out;
    `check` reports one that names a commit the row never names as a fix. P18-2's fixes read `19711bb` only;
  - Graphify's "N preexisting" counts some of the bugs, not findings beside them (review 2 of pull request 4 lists two
    P2 findings under "2 P2 bugs · 1 preexisting"). The Coverage line now reads "1 of them preexisting", and the lines
    of `ded77a4` and `8f3155d`, which said "not counted", are read again so; review 6's intro says why P18-17 is one of
    its four P2 rows;
  - review 7 of pull request 18 (`12505af`, the merged head: no findings, 4 of 4 changed files, coverage incomplete) is
    recorded with its Coverage line;
  - P18-12, P18-13 and P18-15 got their SIMILAR links at the merges `3cb4bce` and `05fcf8f` without the note rule 6 asks
    for; each Evidence now has a Correction that says so, rule 6 names every form of an appended note, and the history
    test checks that appended text starts with one, for every ledger version from the baseline and each version a merge
    brought in (those three appends are the only exceptions it lets through);
  - the recurrence guard has a test for a match of score 2 (same file and symbol, or same file and claim words): a
    guard that asked for a score of 3 fails it.

### Rapier restore refuses a snapshot of another world (follow-up of P18-2)

- The review of the P18-2 fix found, by a probe, that the Rapier adapter's `restore` (the default solver) checked
  nothing of the spec: a mid-run snapshot of `a4-stack` resumed without an error into a spec with the id `other`, into
  one with gravity [0, -1.62, 0] and into one with a larger box, and each run ended in the state of the unchanged world
  (Rapier's snapshot carries gravity, bodies and colliders) under the changed spec's fingerprint. The `SolverAdapter`
  contract (`src/engines/physics/solver.ts`) needs a snapshot of the same spec. FAE's header of a Rapier snapshot now
  records the world id, the body, joint, cloth and soft-body counts and the hash of the whole parsed spec, and `restore`
  refuses a mismatch before Rapier is loaded, with a message in the Jolt adapter's form ("rapier snapshot of … does not
  belong to … (spec …)"). The hash is `specHash` of `src/engines/physics/fingerprint.ts` (the canonical JSON of the
  input fingerprint), now shared by both adapters; the Jolt adapter's own copy is gone, with the same value. Snapshots
  live in memory only (`simulate`'s checkpoints; `simulateCached` takes neither checkpoints nor a resume), so no stored
  snapshot has the older header, and no version changes. Rapier's own snapshot bytes and every state hash are unchanged:
  the 15 benchmark scenarios and the windowed-joint foot world, each resumed from checkpoints at steps 1, n/4, n/2, 3n/4
  and n-1, give the same uninterrupted and resumed state hashes and the same Rapier bytes as before. One world resumes
  inexactly, before and after: `e2-cloth-drape` resumed at step 360, 540 or 719 of its 720 steps (steps 1 and 180
  resume exactly) ends in another state than its uninterrupted run. It is not addressed here; physics engine 0.3.0
  fixes it (above, "A cloth resumes bit for bit after contact"). A cut snapshot or flipped solver bytes still end
  in a `TypeError` ([ADR-034](docs/physics/adr/ADR-034-jolt-adoption.md), Consequences). Test:
  `tests/physics-sim.test.ts` "restore refuses a snapshot of another world (another id; the same id with other gravity
  or a changed body shape)" (on the old code the restore resolved instead of rejecting); the order (refused before the
  module is loaded) is checked by `tests/physics-rapier-load.test.ts` "refuses a snapshot of another solver or another
  world before it loads the module" (the module is mocked; the test fails when `loadRapier()` runs before the check).
- A resume now needs the whole spec unchanged, on Rapier as on Jolt since P18-2: the hash covers every field of the
  parsed spec, so a spec that differs only in `time.durationS`, `time.sampleHz` or `record` is another world too. The
  old Rapier `restore` accepted "extend the run": `a4-stack` (5 s) checkpointed at step 120 and resumed as a 5.5 s spec
  ended in 244d22f0542f260a07b4e50b, the state of a fresh 5.5 s run; it is now refused (`does not belong to`), as the
  `SolverAdapter` contract asks. No caller resumes into a changed spec.
- Review of this change: the Rapier header's world record had the form the Jolt adapter checks, so the Jolt `restore`
  passed a Rapier snapshot of the same spec and ended in a `TypeError` ("Cannot read properties of undefined (reading
  'map')") where it used to refuse with its own message; a Jolt snapshot given to the Rapier `restore` was refused with
  a message that named the same world and hash on both sides. No caller mixes the two solvers. Both headers now name the
  adapter that wrote them (`solver`: `rapier` or `jolt`), and each `restore` refuses any other before it checks the
  world, also a header with no solver (an older one, or not FAE's): "not a jolt snapshot (a rapier snapshot of
  a4-stack)", "not a rapier snapshot (no solver in its header)" (`snapshotOrigin`, `src/engines/physics/solver.ts`). The
  Jolt header gains the field too; snapshots live in memory only, so none has the older header. Test:
  `tests/physics-jolt.test.ts` "refuses a snapshot of the other solver, or with no solver in its header, with a message
  that names it" (on the previous head the Jolt restore of a Rapier snapshot ended in that `TypeError`).

### Graphify review 6 of pull request 18 (0a66ef9)

- P18-17, STILL_OPEN (pre-existing since `a4f8fb8`; `main` has it), fixed in `94ea894`: with recordings of their own
  for some lines and a continuous take for the others, the `file` provider aligned every line of the script with the
  take, including the lines that have their own file and are never cut from it. A take that held only the other lines
  failed the audio stage ("recorded take: line S01-0 not found reliably (score 0.00, …)") after the preflight had said
  the take is aligned "to the other line(s)". It now aligns only the lines without a file of their own, and the key of
  the alignment report covers those lines, so a report made while a line had its own file is not reused once that
  file is gone. Folded into the unreleased audio engine 2.0.3 (contract unchanged); no shot key changes, and
  `NARRATION_VERSION` is unchanged for the same reason as P18-1 (no project has a `voice/` folder). Tests:
  `tests/voice.test.ts` "a line with a file of its own is not aligned: a take that holds only the other line is cut for
  that line, as the preflight says" (fails on the old code), "a take that holds every line, one of which has a file of
  its own: the other line is cut from its own segment", "every line has a file of its own: the take is not transcribed
  and no alignment is written" and, from our review of the fix, "a line file removed between runs in one work dir: the
  take is aligned again for that line" (it fails when the key covers every line again, which the other cases let
  pass: the second run read the report that held only S02-0 and refused S01-0).
- Found by our review of that fix, not by Graphify, and fixed in `86252bb`: a take alignment that failed left its
  report next to the audio cache (the report is written before the scores are checked), and the next run in the same
  work dir read that report without checking the scores. That run cut the line from the take at "match 0.00" and
  delivered it as recorded production narration. A report that is read back is now checked as a fresh alignment is, so
  the run fails again naming the line; the report stays for diagnosis. Pre-existing since `a4f8fb8`, and still the
  case after P18-17's fix whenever no line has a file of its own. Audio engine 2.0.3 (contract unchanged); no shot key
  changes. `NARRATION_VERSION` is unchanged: a line cut that way is cached under the key of the recordings, and with
  the same recordings the stage now fails before it reads a cached line. Test: "fails again on the next run: the report
  it left is read with its scores checked, never cut from at a low match" (on the old code the second run resolved and
  delivered "recorded take take.wav 0.00–1.00 s (match 0.00, cleaned)").
- P18-14, FALSE_POSITIVE: the integration-render skip check reads its reports from `process.argv.slice(1)`, which with
  `node -e` starts at the first report (`process.argv[0]` is the node binary), so `chromium-tests.json` is read. Run
  on Node 22.23.5, the runner's version, the check printed all four reports with clean ones and exited 1 at the first
  report when it held a skipped or todo test or no passed test; `slice(2)`, the finding's reading, would have let that
  pass. `ci.yml` is unchanged; a new test in `8fce545` runs the check as the step writes it on reports in a temporary
  folder and fails on that `slice(2)` mutant, which the earlier test, reading only the step's text, let pass. Test:
  `tests/ci-workflow.test.ts` "the skip check, run as the step writes it, reads every report: a skipped or todo test,
  or no passed test, in any report, the first included, fails it".
- P18-15, FALSE_POSITIVE: a `voice/` folder that exists but cannot be listed makes `voiceRecordings` throw the
  permission error (`EACCES`, naming the folder), as the audio stage on `main` does when it lists the folder; no
  description promised `undefined` for it, and answering "no recordings" would hide the cause behind a false "no
  voice/ folder". The preflight reports its narration check as one that could not run (a warning, as for any probe that
  throws), and the audio stage fails naming the folder. The descriptions of `voiceRecordings` and `kindOf` now say what
  happens (`216f1e7`, comments only). No test: the container runs as root, which lists a mode-000 folder; a probe as
  another user threw `EACCES`.
- P18-16, FALSE_POSITIVE: the render-stage parity test compares the `sha256` of each shot's state, which
  `renderOneShot` takes from the shot file on disk after the render (`fileSha256`), in an output folder of each pass's
  own; equal hashes are byte-identical files. Unchanged.

### Graphify review 5 of pull request 18 (d273efd)

- P18-11 and P18-12, STILL_OPEN, fixed in `e9c4127`: `voiceRecordings` treated any path named `voice` as the folder of
  recordings and any name with a recording's extension as a recording. A `voice` that is a file made the preflight and
  the audio stage throw (`ENOTDIR`) while the `file` provider called itself available, and a folder named like a
  recording (`voice/S01-0.wav/`) passed the preflight as the line's recording before the audio stage failed on it
  ("Is a directory"). It now reads `voice/` only when it is a folder, and counts a name only when it is a file or a
  link to one (a broken link is not); the provider's availability uses the same function. Audio engine 2.0.3 (contract
  unchanged); no shot key changes. `NARRATION_VERSION` is unchanged: no project has a `voice/` folder, and every
  `voice/` state whose result changed failed in the audio stage before, so no cached line exists for it. Tests: `tests/voice.test.ts` "a voice path that is a file, not a folder, holds no recordings: the
  preflight and the recorded provider say so instead of throwing" and "a folder named like a recording is neither a
  line file nor a take; a link to a file is a recording, a broken link is not" (both fail on the old code).
- Found by our review of that fix, not by Graphify, and fixed with it: a broken link anywhere in `voice/` (whatever its
  name) passed the preflight, then made the audio stage throw `ENOENT` while it computed the key of the recordings
  (`voiceFilesKey`). That key now skips an entry it cannot read, as `voiceRecordings` does; for a folder that worked
  before it is unchanged (the same entries, read in the same order). Test: "a broken link in voice/ is no recording:
  the audio stage skips it, as the preflight does" (it fails on the old code with `ENOENT`).
- P18-13, STILL_OPEN (description only), corrected in `e9c4127`: the description of `voiceRecordings` said it returns
  `undefined` for a folder without recordings; it returns a value with no line file and no takes, and that is kept, so
  the preflight names the missing lines instead of saying there is no `voice/` folder. Test: "an empty voice folder is a
  folder without recordings: no line file and no take, and the preflight names the missing lines".

### Kept frames: the encode no longer depends on x264's uninitialized memory

- CI of pull request 18 failed two cases of `tests/encode-equivalence.test.ts`: the same 24 frames encoded from files
  and streamed, both with x264's lookahead off, gave two files. x264 164 r3108 on an AVX-512 CPU reads memory it never
  wrote in its AVX-512 macroblock-tree code, so its bytes followed the encoder's heap (glibc `MALLOC_PERTURB_` 1, 85
  and 170: three files; `mbtree=0`, AVX-512 off or no asm: one). `deterministicX264` now also turns x264's AVX-512 code
  off when x264 detects it (`asm=` with the other capabilities, read once per ffmpeg binary by `x264Capabilities()`);
  `encodeShotFromFrames` passes them for Three.js frames, and Cycles keeps its arguments as given. Frame persistence
  stays off by default; no shot key changes. New case: encodes under three heap fills give one file
  ([ADR-037](docs/production/adr/ADR-037-frame-persistence.md)).

### Shot-selection test: the preflight's Chromium probe is faked with the render stage

- `tests/pipeline-shot-selection.test.ts` fakes the render stage but ran the real preflight, which refuses a `--shot`
  run that reaches render when Playwright's Chromium is missing (`tools.chromium`). CI's `static-and-unit` job has no
  Chromium, so the run ended `failed` there. The test now fakes `defaultProbes.chromium` too, and a new test pins the
  refusal: on a machine without Chromium the run stops in the preflight stage before anything is built or rendered.
  The preflight itself is unchanged.

### integration-render on a slow runner: the multi-browser files alone, limits sized to the slowest runner, every Chromium session closed on a timeout

- **What failed.** At `d273efd` the integration-render job of pull request 18 failed twice: run 50664056366 with one
  timeout, the resume test of `tests/shot-render-frames.test.ts` ("abort at frame N, resume in a new session …") at
  its 300 s limit; run 50664050972 with three, the resume test, `tests/pipeline-run.test.ts` at 600 s and
  `tests/render-stage-parity.test.ts` at 900 s. The run of `1e26298` had passed the same three in 204 s, 280 s and
  562 s.
- **Cause.** The runners: the slow class of one runner image is 2–3x as slow as the fastest run seen (60 earlier jobs
  took 40–84 s for one draft shot render; even the steps before the tests were 1.5–1.8x slower at `d273efd`). And the
  schedule: since `continuity-runtime` left the run, `pipeline-run`'s 3 browsers started at once beside two other
  browser files. No render-path code changed between `1e26298` and `d273efd`.
- **Schedule.** The Chromium step makes four vitest runs: `camera-rigs`, `encode-equivalence`,
  `frame-seek-determinism`, `runtime-session` and `shot-render-frames` together at `--maxWorkers=2`, then
  `pipeline-run`, `render-stage-parity` and `continuity-runtime` each alone. Their exit codes are collected
  (`rc=0`, `|| rc=1`, `exit "$rc"`): before, the step stopped at the first failed run, so `continuity-runtime` and the
  skip check never ran after a failure (at `d273efd` neither did). The skip check now reads all four JSON reports.
- **Limits and job.** Each limit is at least 1.5x the test's time on a runner 3.0x as slow as the fastest CI runner
  seen, in its new schedule, and at least 1.5x the slowest time CI measured for it while it passed (docs/TESTING.md):
  - `pipeline-run` 600 → 900 s, `render-stage-parity` 900 → 1800 s, the two Chromium tests of `encode-equivalence`
    240 → 360 s, the resume test 300 → 900 s;
  - the integration-render job 45 → 75 min: about 52 for the slowest case that passes, and room for one heavy test to
    run to its limit and still be reported.
- **Hygiene.**
  - Sessions through `withOwnSession`, closed when vitest aborts the test: `encode-equivalence` and
    `frame-seek-determinism` (now `it.for`, which hands the test its context; `it.each` does not, and the titles are
    the same), `camera-rigs`, the sequential pass of `render-stage-parity` and each phase of the resume test.
  - The test's `signal` reaches `runPipeline` in `pipeline-run` and the render-stage context in `render-stage-parity`,
    so a timeout ends their renders too.
  - Progress lines: the resume test logs each phase with its time, `render-stage-parity` each pass, `pipeline-run`
    the runner's info log (stages and render progress) and then each stage's seconds, `encode-equivalence` each
    tier's frames.
- **Unchanged.** No assertion, frame, shot, quality tier, render pass or worker count of any test; no test is
  skipped, retried or moved out of CI. `vitest.config.ts` is unchanged, so local runs behave as before.
- **Pins in `tests/ci-workflow.test.ts`:** the three files that run alone; at most 2 workers in a run of several
  files; every run made and the step failing at the end; a job limit of at least 75 minutes.

### Graphify review 4 of pull request 18 (98971f4)

- P18-10, STILL_OPEN, fixed in `229c526`: a line recorded with a lower-case line id (`voice/s01-0.wav`) was no line's
  recording, while the rule that keeps line files out of the continuous takes matches a line name in any letter case.
  Such a file was neither a line file nor a take: without a take the run was refused ("No recorded voice for line
  S01-0"), and with one the take was aligned and the file was ignored without a word. `voiceRecordings().lineFile` now
  compares the line id in any letter case, as it already did the extension; among names with one extension the exact
  name (`S01-0.wav`) comes first, then sorted order. The audio stage and the preflight read the folder through it and
  agree. Audio engine 2.0.2 (contract unchanged); no shot key changes, and `NARRATION_VERSION` is unchanged for the
  same reason as P18-1 (no project has a `voice/` folder). Tests: `tests/voice.test.ts` "uses a line recorded with a
  lower-case line id (s01-0.wav) next to a continuous take, and the preflight agrees" (on the old code the preflight
  chose the take) and the lower-case cases of the two P18-1 tests, which now expect the line's recording.
- P18-9, STILL_OPEN (cosmetic), fixed in `bddb45b`: `scripts/audit-signatures.mjs` tracked only stdout's last
  character, so where npm's stdout and stderr share a terminal or a log, a script line could continue a stderr line
  that npm left without its end. The script now tracks the last character of stdout and of both streams, and starts a
  line when either is open. Graphify's suggested change (stderr updating the stdout tracker) would join a script line
  to an unended stdout line in stdout read alone; a test covers both orders. Tests: `tests/audit-signatures.test.ts`
  "a script line after npm output on stderr that ends without a line break starts a line of its own (one terminal)"
  (fails on the old code) and a new case in "passes the first pass through unchanged".
- P18-8, FALSE_POSITIVE: the download error's proxy hint follows the error and its cause and states a fact, not a
  cause: with `HTTPS_PROXY` set and `NODE_USE_ENV_PROXY` unset, Node's `fetch` does not use the proxy. A probe on Node
  22.23.5 counted 0 connections to a local proxy without `NODE_USE_ENV_PROXY` and 2 with it. Unchanged.

### Graphify review 3 of pull request 18 (1e26298)

- P18-6, STILL_OPEN, fixed in `10a167b`: `x264Capabilities()` kept a failed probe (a run that could not start answered
  [] and stayed cached for the binary), so every later encode of the process kept x264's AVX-512 code. Only an answer
  is kept now (x264's capability line, or an exit 0 such as `none!`); a probe that could not start or ended in an error
  before the line gives [] and the next call asks the same binary again. A successful probe gives the same arguments
  as before. Tests "asks the same binary again after a probe that could not start or ended before x264 answered, then
  keeps the answer" and "keeps an answer without capabilities (none!, exit 0) once per binary"
  (`tests/encode-equivalence.test.ts`, stand-ins for ffmpeg at one `FAE_FFMPEG` path).
- P18-7, STILL_OPEN in the test helpers, fixed in `eccaa96`: the streamed reference encodes of
  `tests/encode-equivalence.test.ts` and `tests/shot-render-frames.test.ts` waited for `'drain'` after a full pipe,
  which never comes once ffmpeg has exited, so a failing ffmpeg left the test waiting for its timeout. They now await
  `ffmpegPipe`'s `write`, which rejects with ffmpeg's error, as `renderShot` and the Cycles grade stage already did
  (production unchanged). Test "the streamed reference encode fails with ffmpeg’s error when ffmpeg exits before its
  input ended" (on the old helper: timed out after 20 s).

### Registry signature gate: a stale attestation response is re-verified by a pinned npm 11

- CI's `npm audit signatures` failed now and then on GitHub's runners with `EMISSINGSIGNATUREKEY` ("tar@8.1.2 has
  attestations but no corresponding public key(s) can be found"), while another run of the same tree verified 112
  registry signatures and 37 attestations. The cause is upstream (npm/cli#10300): some edges of registry.npmjs.org keep
  an attestation response that holds only the keyless provenance, and npm 10's pacote then aborts the whole audit.
- The gate is now `node scripts/audit-signatures.mjs`, run by CI (`static-and-unit`) and by `npm run verify` (F11). It
  runs `npm audit signatures` as before; only when that fails with exactly this symptom does npm 11.21.3, downloaded as
  its registry tarball and checked against a committed sha512 integrity, audit every package again, and its result is
  the verdict (its pacote has npm/pacote#454: a keyless attestation is verified through Sigstore, and every registry
  signature is still required). Any other failure is never retried; a download, checksum or unpack failure fails the
  step. The log names the package, npm/cli#10300 and the pinned npm's counts. `npm audit --omit=dev
  --audit-level=high` is unchanged.
- `FAE_AUDIT_SIGNATURES_FORCE_FALLBACK=1` tests the second pass after a first pass that passed; both must pass. On
  this tree: first pass 112/112/37; forced second pass with npm 11.21.3 112/112/37; a changed integrity failed closed.
- Tests: `tests/audit-signatures.test.ts` (offline), `tests/verify.test.ts` (F11), `tests/ci-workflow.test.ts` (the
  step runs the script after `npm ci`; no bare `npm audit signatures`, `npx --yes` or global install). The fallback
  can go once the project's npm is 11.11.0 or later or the upstream cache is fixed ([DEPENDENCIES.md](docs/DEPENDENCIES.md),
  "Registry signature gate").

### Continuity runtime test on CI: a session per test, and a vitest run of its own

- CI of pull request 18 (head 1e26298, `integration-render`) failed two tests of `tests/continuity-runtime.test.ts`:
  the first (testbed-production-film) timed out at 300 s, and the camera-rig test found jumps on the static rig
  (9.04 m, 99.8°) and the track rig (8.17 m, 88.4°). The three tests shared one runtime session, and a vitest timeout
  fails a test without stopping it: the timed-out test's `resolveShots` went on loading testbed-production-film's shots
  into that page while the next tests ran. Computed in the runtime, the step from the static rig's camera to the camera
  of testbed-production-film S03, and from the track rig's to S04's, gives CI's numbers exactly (9.04265 m, 99.80995°;
  8.17377 m, 88.44563°); only the first test loads S04. With the first test's timeout forced to 8 s the failure
  reproduces locally (the track rig jumps 8.24 m).
- Each test now resolves on a session of its own, closed when the test ends and when vitest aborts the test's
  `signal` (`tests/runtime-test-session.ts`): the timed-out test's next runtime call fails, and no other test's page is
  touched. With the same forced timeout the other two tests pass (track rig 0.03 m). A new case in
  `tests/continuity.test.ts` pins this with an injected session. The tests log each shot as it resolves, so a timeout
  shows where the time went. No assertion changed.
- CI runs the file in a vitest run of its own, after the other Chromium-gated files; each run writes its JSON report
  and the skip check reads both (`tests/ci-workflow.test.ts`). Beside the other files' browsers the first test needed
  more than 300 s on CI; alone it takes about 27–50 s locally (69–77 s in a local run of all eight files together), so
  the timeouts stay 300 s ([docs/TESTING.md](docs/TESTING.md)). No production path runs two operations on one page:
  `src/cli/continuity.ts --resolve` opens its own session and awaits each call, and the render stage keeps one session
  per Chromium slot and closes it after a failed attempt.

### Graphify review 1 of pull request 18 (81af4c7)

- P18-1, STILL_OPEN (fixed): a line recorded with an upper-case extension (`voice/S01-0.WAV`) was used by neither the
  audio stage (`file` provider) nor the preflight on Linux: its extension made it a recording, but its name excluded
  it from the continuous takes and the line lookup only tried lower-case extensions, so it was neither a line file
  nor a take (the stage failed with "No recorded voice for line S01-0"); on a case-insensitive file system the audio
  stage's `existsSync` would find it and the preflight's listing would not (read from the code, not run here). One
  helper, `voiceRecordings()` (audio engine 2.0.1, contract 1.1.0, additive), now names a line's recording and the
  takes for both: the extension in any letter case, the line id exactly (a `s01-0.wav` was then no line's recording on
  any file system; see P18-10). With two extensions for one line, the `VOICE_FILE_EXT` order now wins over letter case
  (`S01-1.flac` and `S01-1.WAV`: the audio stage uses `S01-1.WAV`, where the old lookup used `S01-1.flac`), and a
  lower-case line id (`s01-0.wav`) was still refused by both the audio stage ("No recorded voice for line S01-0") and
  the preflight ("no recording for 1 of 1 line(s) (S01-0)"), as before this fix (both checked with a probe on Linux);
  P18-10 (`229c526`, above) later made it that line's recording. Tests: `tests/preflight.test.ts` "a line
  recorded with an upper-case extension (S01-0.WAV) is that line’s recording, as in the audio stage" and
  `tests/voice.test.ts` "uses a line recorded with an upper-case extension, and the preflight agrees on every name".
  `NARRATION_VERSION` is unchanged (accepted edge case): a line cut from a take and cached by the old code, for a
  project that also has such a file, would be reused until the files in `voice/` change; that needs a cache made in the
  same container, and no project has a `voice/` folder.
- P18-2, STILL_OPEN (fixed): the Jolt adapter restored a snapshot of a changed world with the same id and body and joint
  counts (other gravity, a resized body). The snapshot header now carries a hash of the whole parsed spec and `restore`
  refuses another one. The Rapier adapter's `restore` checks no spec at all; it is unchanged here (reported). Test:
  `tests/physics-jolt.test.ts` "refuses a snapshot of a changed world with the same id and counts (gravity, a body’s
  shape)".
- P18-3, STILL_OPEN (fixed): `pngComplete` read the IHDR and IEND labels at fixed offsets, so a file of IHDR and IEND
  with no image data, a chunk that runs past the end or an IEND before the data passed as a kept frame. It now walks
  the chunks: IHDR first with 13 bytes, at least one IDAT with data (an empty IDAT alone is no image data), IEND
  last, empty and at the end of the file. CRCs are not checked (the record's SHA-256 pins the bytes). `pngImageHash`
  shares the walk; no cache or shot key changes (8,038 PNGs of a local `output/` folder pass and hash as before).
  Test: `tests/frames.test.ts` "walks the chunks: IHDR first, image data, IEND last and at the end; a forged or
  broken structure is no frame" (with a frame from ffmpeg; fresh Chromium and Blender 5.0.1 frames were checked with
  a probe, and `tests/shot-render-frames.test.ts` keeps Chromium frames).
- P18-4, STILL_OPEN (cleanup, fixed): Cycles shots and identity models that both need the production Blender gave two
  `renderer.blender` findings with the same subject and remedy. The preflight now gives one per Blender role, at the
  highest severity, naming each need and its consequence. Test: `tests/preflight.test.ts` "Cycles shots and identity
  models without a production Blender: one finding for the role, naming each need".
- P18-5, STILL_OPEN (cleanup, fixed): `DELIVERY_LEVEL` wrote the level 4.2 limits a second time; it now takes them from
  `H264_LEVELS[42]`, with the same frozen shape and values. Test: `tests/encode.test.ts` "takes the limits of the
  delivery level from H264_LEVELS: the level 4.2 limits are written once".

### Graphify ledger: pull request 18, and two slow hair tests sized to their cost

- `docs/reviews/GRAPHIFY_LEDGER.md` records Graphify's three reviews of pull request 18 (`81af4c7`, `87449b1`,
  `1e26298`) and its seven findings, P18-1 to P18-7, each STILL_OPEN and fixed with a regression test. No review of
  this pull request covered all of it: the first inspected 44 of 227 changed files, the next two only what was pushed
  after the one before, and none re-checked the findings of the first, which were on Graphify's review page and not
  in a review comment. Our triage is in the pull request comment 7891664037.
- `tests/character-detail-dynamics.test.ts`: the two ponytail-in-a-plain-hood tests have a 180 s timeout instead of
  the 60 s default. Each simulates a whole sequence: 30.6–35.4 s on CI, 41.9 s alone on four local vCPUs and
  61.7–66.9 s under a full local check, where it timed out twice. Nothing is skipped and the assertions are unchanged.

### Secret scan: three false positives in Part VI history

- The `secret-scan` job (gitleaks 8.30.1) reported 12 `generic-api-key` matches in Part VI commits: 10 Rapier state
  hashes (24 hex digits) in `docs/physics/benchmarks/jolt-vs-rapier.json`, a generator-source cache key in
  `tests/body-generation-reuse.test.ts` and the run-lock UUID of a fixture in `tests/cancel.test.ts`. None is a
  credential. `.gitleaks.toml` allows each by its file and its exact match (condition AND), so another value in the
  same file or on the same line is still reported; a scan with planted keys in those files still finds them.

### Stage labels aligned with the global roadmap

- Every stage label in the repository now follows docs/GLOBAL_ROADMAP.md, the one source for the nine global stages.
  Its new section "Writing stage labels" gives the forms: a global stage is written "global stage N" (or with its
  title, "Stage 4 — Physics & Animation"); internal work packages keep their labels, "internal Stage 1"
  (global stages 1 and 2), "internal Stage 2" (global stage 3) and "Stage III" (global stage 4), and each file that
  uses one names its global stage once. Bare numbers, "Stage II", "Stage 4 Part IV" and "internal Stage 3" are gone.
  Quotations, file names (`STAGE2_*.md`, `STAGE1_DECISIONS.md`), test files and data values (`stage3`) keep their
  wording. About 360 files changed (documents, ADRs, code comments, human-readable strings and test titles); no
  scope, status, order or dependency of any planned work changed.
- docs/CROSS_STAGE_GENERATION_ROADMAP.md is renumbered to the global stages (numbers 2–7 of its older numbering
  become global stages 3–8, and its "8–9" global stage 9); the key from its older numbering stays in
  GLOBAL_ROADMAP.md for records written before 2026-12-20.
  `DOMAIN_AUDIT.next` (`src/core/generation/domains.ts`) moves to the same global numbers (+1), and
  `tests/universal-generation.test.ts` now checks the "Next global stage" column of
  docs/UNIVERSAL_GENERATION_ARCHITECTURE.md against it.
- New `tests/stage-numbering.test.ts` checks every tracked text file: the roadmap's nine stages and titles, the
  internal mapping table, each label's form, a title that matches its number, the mapping of each internal label to
  its global stage, and every link to a stage heading's anchor.
- Corrected on the way: src/engines/motion/grasp.ts named Part II of internal Stage 2 for the static grasp solver,
  which came in Part III (commit 2753a84).

### Graphify ledger after pull request 16

- Review 2 of pull request 16 (`8fd26e6`, 5/5) found nothing, and pull request 16 was merged as `b4047b0`. Pull
  requests 10 and 11 were closed as superseded by it. P11-2's thread has our replies and is resolved, so P11-2 has
  left "Open"; the threads of P11-1, P12-1, P13-1 and P14-1 have our replies and stay unresolved until the owner
  decides.
- Dependabot rebased pull requests 12 to 14 on `b4047b0`, and Graphify reviewed the new heads (`5fabd7e`, `7111574`,
  `2ae3a84`): 6 findings. Three repeat the stale inventory of P12-1, P13-1 and P14-1 (DUPLICATE, recorded in those
  rows). Three are new and STILL_OPEN at their heads, not fixed because the updates are declined: P12-2 (TypeScript
  7.0.2 fails the typecheck, TS7022 in `contact4.ts`), P13-2 (opentype.js 2 `loadSync` returns `undefined`, so
  caption generation fails) and P14-2 (the Node 26 types accept APIs that the Node 22 runtime lacks). Each new thread
  has our reply and stays unresolved until the owner decides.
- Review 1 of pull request 17 (`2c2bb85`, 3/5) raised one risk, P17-1: the character gate's C12 is unblocked by the
  criterion J flag alone. FALSE_POSITIVE: that acceptance is the acceptance of internal Stage 1 with its lighting, and
  C12 stays `not-measured`. The ledger holds 188 rows for 225 findings; 17 rows (41 findings) are open.
- Review 2 of pull request 17 (`9aa19c5`) found nothing, and pull request 17 was merged as `897b7b8`. The ledger's
  counts are unchanged.

### Dependency updates

- CI actions: actions/checkout 4.4.0 to 7.0.1, actions/setup-node 4.4.0 to 7.2.0 and actions/upload-artifact 4.6.2 to
  7.0.2, the commit SHAs of Dependabot's pull request 10, each checked against its release tag. All three now run on
  Node 24 instead of Node 20. No input that `ci.yml` uses changed: checkout 7 refuses fork checkouts only under
  `pull_request_target` and `workflow_run`, which CI does not use; setup-node keeps its explicit `cache: npm` and is
  given no `registry-url`; upload-artifact keeps `name`, `path` and `retention-days`. Each pin's comment is now its
  exact release (`# v7.0.1`) instead of `# v4 (v4.4.0)`: Dependabot rewrites a comment only when it ends with the old
  version, so pull request 10 left all nine comments at v4. `tests/ci-workflow.test.ts` now requires every pin comment
  to have the form of one exact release, `# vX.Y.Z` (it checks the form; the releases were checked against the SHAs
  with `git ls-remote`), and `docs/security/PUBLIC_REPOSITORY_SECURITY.md` (finding 7) names the new releases.
- Development dependencies from Dependabot's pull request 11: prettier 3.10.2 to 3.10.3, tsx 4.23.15 to 4.23.16 and
  vite 8.4.1 to 8.4.4, with the inventory in `docs/DEPENDENCIES.md` regenerated. The runtime bundle built with vite
  8.4.4 differs from the 8.4.1 one only in two equivalent places, but its hash changes, so cached shots render again
  once. playwright stays at 1.63.0, the pin that matches the Chromium of cloud sessions (revision 1243 in
  `/opt/pw-browsers`): 1.66.0, from the same group, needs revision 1259 (1.66.1 needs 1260). `scripts/setup.sh`
  downloads a missing build (`npx playwright install chromium` ignores `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD`; for 1.66.0
  it took 15 s and about 720 MB in a cloud session, and the browser then launched), but a session that runs `npm ci`
  without the script fails at the browser launch while `npm run check` stays green (its real-Chromium case is
  skipped), and every render would move from Chromium 153 to 160 without a render comparison. Keeping the pin, or
  taking 1.66 with that download and a render comparison, is the owner's decision.
- Declined, each pull request left open for the owner's decision (`docs/DEPENDENCIES.md` now gives the reasons under
  "Upgrades deliberately not taken", and its Node row the requirement of `engines`, 22.12 or newer):
  - TypeScript 7.0.2 (pull request 12): `tsc --noEmit` fails (`contact4.ts`, TS7022). 7.1.2 typechecks; TypeScript 7
    belongs in its own change with the full check.
  - opentype.js 2.0.2 (pull request 13): `loadSync` returns undefined (7 tests fail), font names moved, and the new
    kerning narrows Inter text by up to 3.3 %, which moves caption line breaks.
  - @types/node 26.6.12 (pull request 14): the runtime is Node 22, and the Node 26 types admit APIs that Node 22 lacks
    (`URLPattern` compiles, then throws a ReferenceError).
- Every Dependabot npm pull request fails CI at the dependency gate until its inventory is regenerated: Dependabot does
  not run `node scripts/deps-report.mjs --write`, and the gate runs before `npm ci`, so a red gate also hides the
  typecheck and the tests.
- Graphify ledger: reviews 5 and 6 of pull request 15 (`dfec797`, `366fa70`) found nothing, review 6 with incomplete
  coverage. The reviews of Dependabot's pull requests 10 to 14 add five findings (none on pull request 10): P11-1,
  P11-2, P12-1, P13-1 and P14-1, all STILL_OPEN at their heads. P11-2 is fixed in `f13564f`; P11-1 is not taken
  (playwright stays at 1.63.0); P12-1, P13-1 and P14-1 belong to declined updates. All five stay under "Open" until
  their threads are answered and resolved. Graphify's review of this pull request (`7aed1d0`, 4/5, no bug) found one
  cleanup, P16-1: the two pin rules of `tests/ci-workflow.test.ts` each walked the jobs and steps; they now read one
  list, `usesEntries` (`274657e`, with a test for a job's reusable workflow). The ledger now holds 184 rows for 218
  findings and 24 claims raised more than once, and 15 rows (36 findings) are open.

### Follow-ups after pull request 7

- Review of the follow-up fixes: the output-grace test of `run` times the simulated group from `run`'s first look at it,
  so the old once-a-second look fails it on a loaded machine too; `docs/TESTING.md` and `run`'s comments state the
  100 ms look and the blocked case of a signal after a clean report; `distinctInSpans` ignores an empty (reversed) span
  instead of counting it negative, and its test adds a range of 2^40 vertices that nothing with a value per vertex can
  hold; a look-dev story sheet of one shot is drawn without `xstack`, which needs two inputs, and one of none is refused.
- `npm run verify`: a vitest run (the first or the timeout re-run) that an outside signal ends after it wrote a report
  with no failure is blocked, not a fail: it did not finish. After a command exits, `run` looks at its process group
  every 100 ms instead of every second, so it stops reading output held by a process that left the group one second
  after the group is gone, as documented, not up to two.
- `npm run verify` F6: when the timeout re-run writes no JSON report and is not ended by a signal, the reason now says
  that the re-run wrote no report (with its exit code) instead of "failed again". The status stays a fail, as for a first
  run with no report.
- Asset import: the `delete_verts` info message of an mhclo counts each vertex once. A repeated or overlapping index or
  range was counted again, so the message could name more vertices than the file lists, more even than the base mesh
  has. The count merges the listed spans rather than collecting a value per vertex, so a file of many full-mesh ranges
  is still read in milliseconds (50 000 such lines: 50 ms, against 11 s for a set of every vertex).
- Look-dev story sheets: the sheet is built by `writeStorySheet` (`src/cli/lookdev-story-sheet.ts`), which an
  FFmpeg-backed test runs: FFmpeg sets no `text` option, and each `textfile` holds exactly its label. The earlier test
  only searched the source of `lookdev-story.ts`.
- Standing rule: CLAUDE.md now asks for a clean-up after every finished stage. Whatever the stage needed only for a
  while and is certainly dead (one-off scripts and probes, temporary fixtures and test projects, scratch notes,
  replaced flags and fallbacks, code with no caller, merged worktrees and caches no film needs) is removed. Anything in
  doubt stays and is listed in the stage report. Kept records, remote branches, pull requests and everything films need
  are never removed. The steps are in `docs/DEVELOPMENT.md`, "Clean-up after a stage".
- Graphify ledger: `docs/reviews/GRAPHIFY_LEDGER.md` now covers reviews up to review 16 of pull request 7 (`162e088`)
  and reviews 1 to 4 of pull request 15 (`33b17ff`, `2c4e2de`, `a8e926d`, `87b7248`). It holds 178 rows for 212
  findings and 23 claims raised more than once, and 10 rows (31 findings) are still open. All six findings of review
  16 are false positives, each checked again at the reviewed commit. Five repeat earlier claims: G7-9, G7-30 and
  R12-1, R14-4 and R15-1, C-21, and C-19. The sixth, R16-4, is a new claim about the intended wait of `run` in
  `scripts/lib/verify-run.mjs`. Graphify's formal verification of `162e088` again names the `seated_legs` fix of C-24
  item 10 (`b38f829`), which is not a finding. R15-1's thread has now been answered and resolved, so R15-1 is no
  longer open, and the rows of R15-2 and R15-3 now link the review 15 triage comment.
- `npm run verify`: a vitest run (the first or the timeout re-run) that exits 129, 130 or 143 with no JSON report now
  makes F6 blocked, not failed. Those exits come from an outside signal: vitest's own handler gives 130 on SIGINT and
  143 on SIGTERM, and 129 is a SIGHUP as a shell reports it. A report that shows a failure is still a fail. F6 now
  deletes the re-run's report before the re-run, so a file left by another run can no longer stand in for a re-run
  that wrote none. Path redaction in committed records and verify reports now also recognises a colour code with
  colon sub-parameters (such as `ESC[38:5:196m`) before a path. The doc comment of the verify command runner now says
  that once a command has exited, it waits for a process of the command's own group only while the command's output
  is open, and with no time limit for as long as that process runs.
- Tests no longer write into the checkout's `projects/`. The project-identity test in `tests/pipeline.test.ts` now
  uses a temporary `FAE_PROJECTS_DIR` with its own `FAE_OUTPUT_DIR` and removes it afterwards, so tests that read
  every `projects/*/project.json` in parallel workers (`tests/cycles.test.ts`, `tests/character-e2e.test.ts`) can no
  longer see a half-written or leftover project. Three Python tests import modules from `src/` with `python3 -I`:
  posture, head-export-import and identity-asset-reference-pose. `-I` ignores `PYTHONDONTWRITEBYTECODE`, so they left
  bytecode under `src/`; they now also pass `-B` and leave none. The local-model redirect test restores the stub
  server's answer in a `finally` block, so a failed expectation no longer leaves the server redirecting later tests.
  The asset-import `delete_verts` information message and `docs/character-system/ASSET_VALIDATION.md` now say the
  count is of base-mesh vertices, helper vertices included, and that only the body vertices among them are masked;
  they used to say "body vertices". The `appearance_gen.py` module docstring no longer says `delete_verts` is unused:
  it is used only as a render mask, and the skin it hides is never deleted. `read_delete_verts` now refuses a
  reversed range read without a bound (`max_index=None`, which no caller passes today) with a `RuntimeError` instead
  of crashing with a `TypeError`.
- Look-dev story contact sheets now draw each shot label from its own private temporary file (drawtext `textfile`
  with `expansion=none`), never as text inside the FFmpeg filtergraph. Labels with quotes, `%`, backslashes or text
  shaped like a filter option (for example a `textfile` option) are now drawn exactly as written instead of breaking
  the sheet or being parsed by FFmpeg. A label stays on one line and is drawn in full: line breaks, form feeds,
  vertical tabs and NUL characters in it are drawn as spaces. The font path is now escaped for the filtergraph too.
  The temporary files are removed afterwards, also when the sheet fails. The `escapeDrawtextText` helper, used only
  by lookdev-story, is replaced by `escapeFilterValue`, `drawtextFromFile` and `withLabelFiles` in
  `src/lib/media/ffmpeg.ts`, covered by `tests/drawtext-labels.test.ts`.

### Public repository security, licence notices

The repository is public. Audit and safeguards: [docs/security/PUBLIC_REPOSITORY_SECURITY.md](docs/security/PUBLIC_REPOSITORY_SECURITY.md).
No licence is added or changed, and no production output or default changes (the models integration moves to 1.1.0).

- `SECURITY.md` (private vulnerability reporting through GitHub, no personal contact details), `.github/CODEOWNERS`,
  `.github/dependabot.yml` (monthly grouped npm and GitHub Actions version updates).
- CI: actions pinned to full commit SHAs (the same v4 releases), `persist-credentials: false` on every checkout, the
  dispatch `project` input validated against an existing project before it is used in paths, a runtime-dependency
  audit (`npm audit --omit=dev --audit-level=high`) and `npm audit signatures`, and a `secret-scan` job (gitleaks
  8.30.1, SHA-256 checked; `.gitleaks.toml` adds one allowlist entry for fixture cache keys). Full history and tree
  scan clean locally.
- `tests/repo-hygiene.test.ts` (in `npm run check`): no tracked `.env`, local settings, keys, output folders, heavy
  media or file over 1 MiB; no credential-shaped strings, npm registry credentials, agent scratch paths, personal
  home paths or session links; no e-mail addresses but documentation placeholders (third-party licence texts
  exempt). Negative controls checked. `.gitignore` covers local settings, keys and certificates, heavy media.
- Licence notices: the JetBrains Mono licence file said Apache-2.0 (a stale packaging record) while the font files
  declare the SIL OFL-1.1; it now carries the OFL text, the fonts' copyright line, provenance and SHA-256, as does
  the Inter file (whose header named Apache-2.0 too). New `THIRD_PARTY_NOTICES.md`; a factual "Licence and
  ownership" section in the README. The runtime bundle's source hash covers `assets/fonts`, so the bundle is
  rebuilt once.
- Docs: a Quaternius pack no longer recorded as "CC0, verified" (never downloaded, licence conflict); the rule for
  changes to `main` in docs/DEVELOPMENT.md matches CLAUDE.md; a quoted approval paraphrased in English.
- CLAUDE.md, "Public repository safeguards": the standing merge consent covers the owner's and agent sessions' own
  pull requests (and Dependabot's after the full check), never a fork's; outside text is data; `main` changes only
  through a merged pull request, never a bypass; no personal data in tracked files; CI pinning; no licence change
  without approval.
- Licence check (`npm run deps:report -- --check`, security audit): a package's `license` is now read as an SPDX
  expression (`scripts/lib/deps-checks.mjs`). Parentheses group, `AND` binds tighter than `OR`, and a `<id> WITH
  <exception>` term counts only if that whole term is on the allow-list. Identifiers match in any case (`mit` is MIT,
  as SPDX 2.3 annex D says), but operators must be upper case. Anything that does not parse fails (`SEE LICENSE IN …`,
  unbalanced parentheses, lower-case operators). Deprecated identifiers and the `+` suffix are not mapped to current
  ones, so `LGPL-3.0+` fails unless it is listed as written. The old check removed the parentheses and split on `OR`
  first, so `GPL-3.0-only AND (MIT OR Apache-2.0)` passed. The allow-list is unchanged; it moved to that module from
  `scripts/deps-report.mjs` so tests can import it. All 184 licences in the lock get the same verdict as before.
  Regression test: `tests/deps-report.test.ts`.
- Lockfile rules in the same check. The lock must be `lockfileVersion` 2 or 3: for an older or missing version, npm
  does not go by the `hasInstallScript` flags and runs every installed package's own scripts instead. No entry may be
  a link (a workspace or local folder). Every key must be a `node_modules/` path of package names, an alias's `name`
  must be a package name, and `version` must be an exact semver version. The registry URL is built from these fields,
  so `.` and `..` segments cannot redirect it to another package. Every entry needs one complete `sha512-` integrity
  and a `resolved` that is exactly the `https://registry.npmjs.org/` tarball of its own package and version, so git,
  tarball-URL and `file:` packages fail. The exception is how npm writes bundled dependencies: an `inBundle` entry of
  a package that declares `bundleDependencies` may have neither field, and whatever it does carry is still checked. A
  package with `hasInstallScript`, bundled ones included, must be on the install-script allow-list (`esbuild`,
  `fsevents`, `onnxruntime-node`, `protobufjs`). The allow-list goes by the real package name, so an npm alias cannot
  borrow an allowed name. The lock passes as it is (184 packages). The generated part of `docs/DEPENDENCIES.md` lists
  the packages with an install script. Its hand-written part says what the check verifies and what it does not:
  vulnerabilities and signatures (which CI checks with `npm audit` and `npm audit signatures`), licence texts, what
  install scripts do, node-gyp builds of packages that ship a `binding.gyp`, and models. The upgrade procedure adds
  `npm audit --omit=dev --audit-level=high` and `npm audit signatures`. CI (`static-and-unit`) now runs the check
  before `npm ci`. It needs no `node_modules`, so a lock that breaks a rule fails before any install script runs.
  Regression test: `tests/deps-report.test.ts`.
- Approvals and creative reviews (`fae approve`, `fae review`, `fae produce --yes`) are recorded as `FAE_OPERATOR`
  (trimmed). If that is unset or blank, they are recorded as `operator` (`operatorName` in `src/core/config.ts`). The
  default used to be the OS user name, which the committed `projects/<id>/production.json` would publish in this
  public repository. Nothing compares the recorded name with the current user. `.env.example` and the variable's
  description say that the value is public. `docs/security/PUBLIC_REPOSITORY_SECURITY.md` marks findings 14 and 18 as
  done. Regression test: `tests/operator.test.ts`.
- Local speech models (security audit SC-01): Kokoro-82M and Whisper base.en are pinned the same way as
  `config/resources.json`. Each model is pinned to one Hugging Face commit (`1939ad2a8e41…`, `51eefc0af78b…`), and
  each file to a size and SHA-256 (`src/integrations/models/models.ts`). `models fetch` downloads each file itself
  from `https://huggingface.co/<repo>/resolve/<commit>/<file>` and hashes it while writing it to a temporary file. The
  file is renamed into place only when it matches; a mismatch deletes it and fails. A cached file that no longer
  matches is deleted and fetched again. `.part` files left by a killed download are removed on the next fetch. Every
  model load now hashes the cached files against their pins first (0.73 s for Kokoro, 0.61 s for Whisper on 4 vCPU). A
  file that changed after the fetch is downloaded again, or refused when downloads are off. transformers.js may never
  download, because it read the mutable `main` branch and kokoro-js cannot pass a revision. Whisper now lists all
  seven files it reads (four before). `modelCached` needs every file at its pinned size, and the new `models verify`
  re-hashes the cache. A pin must be the model's own key, and no repository or file path may leave the cache.
  `FAE_OFFLINE=1` still refuses a missing model as before. All eleven pins were checked without credentials against
  the Hugging Face API, the LFS headers and the downloaded small files, and they equal a cache from the earlier,
  unpinned download. The models and the output do not change. The registry records `kokoro-82m-onnx` and
  `whisper-base-en-onnx` now point at the pinned commit with the total pinned size; Kokoro's record pointed at `main`.
  Models integration 1.1.0, contract 1.1.0 (additive); docs/engines/models.md. Regression test:
  `tests/models-pinning.test.ts`.
- Committed records name no local directory (security finding 19). `withoutLocalPaths` (`src/core/paths.ts`) writes
  the checkout as `.`, an output directory outside it as `$FAE_OUTPUT_DIR` and the home directory as `~` in the text
  that goes into `projects/<id>/production.json`: a failed stage's detail, a run's error and an interrupted run's
  reason. It matches whole directory names only, longest first, and also matches the resolved spelling of a linked
  directory. `recordedPath` / `resolveRecordedPath` write and read back film paths (`output.file`, `output.archived`)
  and the artefact index's report paths. A path is written repository-relative, or as `$FAE_OUTPUT_DIR/…` or `~/…`.
  `fae approve`, `fae review` and delivery now resolve a recorded film against the checkout, not the current
  directory. Tool output in an error message (ffmpeg stderr, QC luma sampling, Cycles shot render, grade encode,
  identity-asset build) is cut at a whole line (`outputTail`), so a cut can no longer leave part of a path, such as a
  home directory's user name. A machine with no home directory (HOME unset, a user with no passwd entry) still records
  its runs. The registry's one absolute `source` is now `src/pipeline`. `output/<id>/state.json` and the logs are
  never committed and keep the full paths. Existing history entries are not edited. Tests:
  `tests/local-paths.test.ts`, plus new cases in `run-lifecycle`, `artifact-index` and `resources`.
- `THIRD_PARTY_NOTICES.md` no longer says the npm packages carry "permissive licences only" (audit follow-up): the
  licence allow-list also admits MPL-2.0 (`lightningcss`, development only) and LGPL-3.0-or-later (the prebuilt
  libvips binaries of `sharp`), and the notice now names both. `tests/repo-hygiene.test.ts` fails when a locked
  package has a licence that is neither permissive nor named, as a whole id, in the npm row of the notices (failed on
  the old text).
- docs/security/PUBLIC_REPOSITORY_SECURITY.md, "Licence options" (audit follow-up): what GitHub's Terms of Service
  grant GitHub, its affiliates and other users for a public repository whatever licence it carries (sections D.3 to
  D.8, E and J.3, quoted, with links), model training included. No licence is added or changed.
- docs/security/PUBLIC_REPOSITORY_SECURITY.md: GitHub settings re-read on 2026-12-18 and the owner actions O1 to O8
  brought up to date. Pull requests are enabled again and the stale branches are gone; the merge-method setting, the
  rules, the security settings, the e-mail setting and the public draft-film artifacts are as they were.
- `tests/repo-hygiene.test.ts` guards what an agent session and `npm ci` obey (audit finding C-07; before, it caught
  only local-only files, `.claude/settings.local.json` and `CLAUDE.local.md`, and an npm credential in `.npmrc`):
  tracked agent configuration is `CLAUDE.md` and one `SKILL.md` per skill in the root `.claude/skills` with a name
  and a description only, written from column 0, so a committed settings file, hook, MCP server list, nested
  instruction file, `.claude` directory below the root or tool grant fails; `.npmrc` may hold only its listed setting,
  with its listed value; `package.json` stays private with none of the ten scripts an install runs
  (`predependencies`, `dependencies` and `postdependencies` included), and there is no root `binding.gyp` (for which
  `npm ci` runs `node-gyp rebuild`). Not covered: the text of `CLAUDE.md` and of the skills, and instruction files of
  other agents. Negative controls for each kind of change.
- docs/security/PUBLIC_REPOSITORY_SECURITY.md: the fourteen contribution-control findings (C-01 to C-14), which the
  audit had left without its independent check, are verified against the code and the readable GitHub settings: two
  handled by the owner since (pull requests, stale branches), five handled in the repository, seven still true and
  the owner's to change. Owner action O2 gains two steps (the bypass mode "For pull requests only", the rule
  "Require signed commits"). New `CONTRIBUTING.md`: what is open to outside contributions today; it adds no terms.

### Stage III Part VI, batch 1: pipeline defects from the handover audit

Defects found in the handover audit of Parts I–V, fixed with regression tests. Engine versions: story 2.5.0, qc 2.4.1,
character 2.8.1, cycles 0.8.1. The committed `backends.default` stays `threejs`, and every project and testbed still
validates. Docs updated: README, the production-manager skill, CONFIGURATION (new Render backends section, film
format rules), ARCHITECTURE (run and queue locks, QC check count), HOWTO, ASSET_STRATEGY, RENDERING (the high tier),
SHOT_QC, BLENDER_ENVIRONMENT, PRODUCTION_APPEARANCE, GLTF_ADAPTER, PART4_AUDIT, and the story, qc, character and
cycles engine changelogs.

- Delivery integrity: a delivered package never changes afterwards. Every file in it is its own copy; only the film
  may be hard-linked, because composeFilm replaces it by renaming a new `.partial.mp4` over it.
  `fae deliver --verify <dir>` (new) re-hashes a package against its `manifest.json` and exits 1 on a changed, missing
  or extra file or an invalid path.
- Run lifecycle: new `stopped` (`--stop-after validate` or `render`, `fae render`) and `interrupted` statuses. One run
  per project at a time (`output/<id>/.run.lock`): a second run fails with "another run of this project is in
  progress" and records no history entry; a stale lock is taken over. SIGINT/SIGTERM is recorded with `finishedAt`
  before exit 130/143, and any other early exit is recorded too. A run left `running` by a process that is gone is
  marked `interrupted` by the next run; `fae status` reports it without writing; entries with no `runner` show as
  `running?`. SIGHUP (a closed terminal) is not handled yet.
- Queue, format and estimate: queue ids carry a random suffix and every queue update holds a lock on `output/`, so no
  job is lost or claimed twice. The validator refuses a format whose aspect differs from the quality tiers (9:16),
  whose width or height is not positive and even, whose frame is larger than H.264 level 4.2 of the delivery encode
  allows (8,704 macroblocks; 1134x2016 and up), or whose fps is not a whole number from 24 to 60. The QC format check
  title comes from the spec. `fae estimate` prints the disk size as "unknown", naming the shots with no measured
  size, instead of counting them as 0 MB.
- Blender 5.0 F-curves: Blender 5.0 removed `Action.fcurves`, so every Cycles shot with a walking character and the
  parity `neutral` pass failed on the production Blender 5.0.1. The Cycles adapter reads F-curves through
  `anim_compat.py` (slotted actions: layers, strips, the slot's channelbag); without an `is_action_layered` flag an
  action with no `Action.fcurves` is read as slotted, so a keyed action never reads as an empty list. The adapter's
  cache key changes, so cached Cycles shots render again. A static test fails if any Python file under `src/`,
  `poc/`, `scripts/` or `tests/blender/` other than the adapter's `anim_compat.py` reads `.fcurves`.
- Character engine: the glTF reader (1.0.1) refuses values of the wrong JSON type (URIs, lists and their members,
  indices, lengths and counts) instead of coercing them, and `character gltf` reports a reader exception as an error
  finding (exit 1); appearance requests hold their own copies and `APPEARANCE_CATALOG` is deep-frozen, so no caller
  can change the shared catalogue or another request; the look-approval key covers wear above 0 (a clean look keeps
  its key). The version bump changes the motion engine's `cupScenarioKey`, which is only recorded in its reports.
- `backends.default` (config/render.json) is honoured: a shot without `render.backend` is planned, estimated,
  validated and judged by shot QC with the default backend. With the committed `threejs` nothing changes.
- Run records name no machine: `runner.host` in `production.json` is `host-` plus 16 hex digits of a salted SHA-256.
  The salt is `output/.host-salt` (never committed); `fae status` does not create it.

### Stage III Part VI: production orchestration (work packages 2 to 10)

Work packages 2 to 10 of the Part VI plan (work package 1, the pipeline seams of ADR-044, is on `main` already). Each
has an ADR in `docs/production/adr/` with the status "Accepted (draft)"; the register is in
[docs/README.md](docs/README.md). The defaults named below are the committed ones. Engine versions are unchanged, apart
from the physics contract (1.1.0, the Jolt adapter below): the version bumps these changes call for (qc and cycles among
them) are left to work package 11. `package.json` stays 0.16.0.

- **Run lifecycle (WP2, [ADR-035](docs/production/adr/ADR-035-production-lifecycle.md)): a run moves only along the
  transitions the lifecycle lists, and ends `succeeded` or `awaiting-approval` only with its evidence.** `transitionRun`
  refuses a transition `RUN_TRANSITIONS` does not list, and `REQUIRED_EVIDENCE` names what such a run must have recorded
  (QC; since WP6 the validated video, since WP7 the catalogue registration). A run can now end `cancelled` (the status
  work package 1 declared; `interrupted` came with batch 1), and a full disk ends a run `interrupted`, not `failed`.
  `fae status` prints the production's phase first (`phase:` one of retired, in-production, interrupted, failed,
  cancelled, delivered, completed, review, ready, draft), and for a run in progress its heartbeat from `progress.json`.
  Commands refuse what the phase does not allow.
- **New lifecycle commands (WP2).** `fae cancel <id> [--reason "..."] [--force]` asks the run in progress to stop
  (`cancel.request`): a `fae produce` or `fae render` on this host is sent SIGTERM, a queue runner stops the run at its
  next check (`--force`: SIGTERM it too, once the request is 30 s old); the run ends `cancelled` and is never resumed on
  its own. `fae resume <id>` resumes the latest run (interrupted, failed or cancelled) with the options it recorded,
  never with `--force`. `fae retire <id> [--note "..."] [--undo]` retires a production: produce, render and resume
  refuse it until `--undo`, and its records and files stay as they are. `fae queue cancel <jobId> [--reason "..."]`
  cancels a queue job; a job whose production is busy goes back to the queue without counting an attempt. `--stop-after`
  accepts only `validate`, `preflight` or `render`. `fae produce`, `fae render` and `fae resume` exit 1 when the run
  ends `failed`, `interrupted` or `cancelled`. SIGHUP (a closed terminal) is still not handled.
- **Preflight (WP3, [ADR-038](docs/production/adr/ADR-038-preflight.md)): a run checks what it needs before it renders
  anything.** The `preflight` stage (a stub since work package 1) now runs its checks and writes
  `runs/<runId>/preflight.json`; every check runs, scoped to the stages the run reaches.
  `fae preflight <id> [--quality q] [--shot S] [--stop-after stage] [--frames png|none] [--audio mix|none] [--json]`
  runs the same checks with the run's options, renders nothing and exits 1 when the report blocks. What the installed
  ffmpeg can do comes from one place (`src/lib/media/capabilities.ts`). The disk plan gives each item its basis
  (`measured`, `benchmark` or `bound`), and `fae estimate` prints a size it cannot know as `unknown (bound N MB)`.
- **Kept frames (WP4, [ADR-037](docs/production/adr/ADR-037-frame-persistence.md)): a render can keep its frames as PNG
  and encode the shot from them; off by default.** One frames library (`src/lib/media/frames.ts`, frame manifest
  `fae.frames/2`). `frames.persist` in `config/render.json` is `none` on every quality tier, so a run keeps no frames
  unless it asks with `--frames png` (`fae produce`, `fae render`, `fae preflight`); `retain` is `until-shot-verified`,
  `reserveMB` 2048. `fae frames <id> [--quality q] [--fast] [--json]` lists the kept frames per shot and changes
  nothing; `fae render <id> --shot S --frames a-b` renders those kept frames of one shot again. A Three.js shot can
  resume from kept frames at draft and final after the seek-determinism gate. A shot encoded from its frames
  (`encodeShotFromFrames`) turns x264's threaded lookahead off (`sync-lookahead=0`) for Three.js; Cycles keeps its
  encoder arguments. Activating frame persistence is left to WP11.
- **Jobs and scheduler (WP5, [ADR-036](docs/production/adr/ADR-036-job-model.md)): the render stage runs each shot as a
  job of an in-process scheduler.** `src/pipeline/jobs.ts` and `src/pipeline/scheduler.ts`; a job starts only once it
  holds every slot it needs, and a Cycles job is also admitted by memory. The run's journal is `jobs.json`,
  `events.jsonl` and `progress.json`. The failure policy is `drain`: after a shot fails for good, no new shot starts and
  the running ones finish (`fail-fast` exists, but no option selects it). A Cycles shot gets 2 attempts (it had 3); a
  Three.js shot keeps 3.
- **Encode, validate, audio (WP6, [ADR-039](docs/production/adr/ADR-039-encode-validate-audio.md)): every encode uses a
  named preset, and the film is validated before it counts.** Presets `intermediate`, `delivery-h264`, `review-h264`,
  `audio-aac`, `preview-h264` and `poster`; `master-prores` is opt-in, and `hevc` is refused until the open decision
  P6-O1. `validateVideo` (`video-validation@1.0.0`, 14 checks) runs after compose; a film that fails is encoded once
  more, then the run fails. The evidence is `runs/<runId>/validation.json` and `encoding.json` (encoder provenance).
  Three new QC checks, `faststart`, `colour` and `metadata`, do not block and pass when the file is as declared; QC
  files are replaced atomically. `--audio none` makes a silent film that can never be approved; the default stays `mix`.
  A film made as before keeps its bytes and its QC verdict.
- **Output catalogue (WP7, [ADR-040](docs/production/adr/ADR-040-output-catalogue.md)): every finished film becomes an
  immutable, numbered version.** The catalogue (`src/pipeline/catalogue.ts`, `fae.catalogue/1`) is
  `projects/<id>/catalogue.json`, committed; the protected productions keep theirs in `output/<id>/catalogue.local.json`
  until the open decision P6-O2. The `register` stage now writes `outputs/v<NNNN>-<quality>/` (the film as a hard link,
  a preview, a poster, copies of the QC files and `manifest.json`), and a run is complete only once its film is
  registered. The 5 newest versions of each tier but final are kept; final and pinned versions are never pruned. New
  commands `fae catalogue list|show|verify|verify-file|check|backfill|receipt|confirm`;
  `fae approve <id> film [--version=<n>]` approves a catalogue version.
- **Resources and retention (WP8, [ADR-043](docs/production/adr/ADR-043-resources-retention.md)): disk and memory are
  admitted per job, and what a run leaves behind can be cleaned.** A full disk is never retried and ends the run
  `interrupted`. A render job that keeps its frames (every Cycles shot, and a Three.js shot with `--frames png`) starts
  only when the free space, less a 2 GiB reserve (`frames.reserveMB`), covers them. `jobs.json` records each job's peak
  resident memory, and `runs/<runId>/render-report.json` (also copied into the version) sums the run up. A run sweeps
  the temporary files of writers that have ended; preflight checks `resume.frames` and `resume.stale`.
  `fae clean <id> [frames] [shots] [versions] [outbox] [--quality q] [--dry-run] [--yes] [--json]` frees disk space;
  without a category it only shows what each would free. The outbox rule matches a staged package to its send.
- **Render configuration and downgrades (WP9, [ADR-042](docs/production/adr/ADR-042-quality-downgrades-metadata.md)): a
  run resolves its render configuration once and records every downgrade.** `runs/<runId>/render-config.json`
  (`render-config@1.0.0`), its hash in `production.json` and the catalogue. Recorded downgrades: `quality-tier`,
  `backend-fallback`, `identity-model-skipped`, `narration-scratch`, `audio-none`, `frames-none`, `master-skipped`,
  `upscale`. The new QC check `downgrades` warns about each, and blocks `backend-fallback`, `narration-scratch` and
  `audio-none` at final; an upscale is an error at final. Opt-ins, off by default and refused for ARCHIVE 001–003: MP4
  tags (`delivery.metadata: 'fae-tags@1.0.0'`) and a ProRes master (`delivery.outputs: ['master-prores@1.0.0']`). The
  poster time (`delivery.poster.at`, default 40 % of the film) is optional and allowed for every production. New
  productions get the defaults profile `new-production@1.2.0`.
- **Delivery by catalogue version (WP10, [ADR-041](docs/production/adr/ADR-041-delivery-transports.md)): a delivery is a
  new package of one version, never rewritten.** `fae deliver <id> [--version=<n>] [--json]`, with
  `--transport=local|outbox|github-artifact` and `--target=claude-file|claude-artifact`, writes
  `delivery/v<NNNN>-<time>-<6 hex>/` and records it `staged`; only a receipt
  (`fae catalogue receipt … --sent-sha256=<sha>`) or a person's confirmation (`fae catalogue confirm … --note "..."`)
  moves it on (for a `local` delivery, a clean `fae deliver --verify` of its package records it `automated`).
  `fae deliver --verify <dir>` also decodes the media of a version package. `scripts/fetch-delivery-artifact.sh` fetches
  and checks a CI artifact. CI: a manual `delivery` job (`workflow_dispatch` with `delivery=true`; the film is uploaded
  only from a private repository, `FAE_REPOSITORY_PRIVATE`), and the `integration-render` job now runs eight Chromium
  test files and fails on a skip. Scenario H (`docs/production/SCENARIO_H.md`) was not PASS then: the final film was sent
  through `outbox` to `claude-file` and awaited the person's confirmation (it is PASS for `claude-file` since
  2026-12-21, see "Scenario H follow-up fixes"); `local` and `claude-artifact` are NOT TESTED,
  and `github-artifact` was not run (the film is BLOCKED on a public repository).

### Stage III Part VI: packages X1 to X13, X15, X16 and the Q1 rehearsal

- **X1: Cycles scene diagnostics read the real scene.** QC's `scene` check (`src/engines/qc/checks.ts`) failed every
  Cycles shot as an empty scene before (the diagnostics were placeholders). An abort now stops a running Blender
  (SIGTERM, then SIGKILL after 3 s); this replaces "a Blender render already running is not interrupted" in the
  render-stage entry under "Automated review of pull request 7".
- **X2: character production contract (`fae.character.production/1`).** `inspectCharacters` and `prepareCharacters` in
  one place; not wired into a run yet (X17). [ADR-045](docs/production/adr/ADR-045-character-production-contract.md),
  `docs/production/CHARACTER_PIPELINE.md`.
- **X3: renderer comparison.**
  `npx tsx src/cli/renderer-compare.ts [--quick|--full] [--no-history] [--reuse=…] [--dry-run]` compares the two
  renderers on 18 properties (12 must match, 2 may differ with a named cause, 4 are not compared, each with its reason);
  `docs/production/RENDERER_COMPARISON.md`.
- **X4: Blender validation.** `npx tsx scripts/blender-validation.mjs [--only <step>] [--write-c10]`;
  `docs/production/BLENDER_VALIDATION.md` gives the verdict PARTIAL (66 pass, 3 fail, 8 not run). C10 stays FAIL on 4
  bodies (378 of 384); 28 Blender rows were added to `docs/deformation/benchmarks/c10.json`.
- **X5: the production plan.** Scenes are derived, shots are explicit;
  `npx tsx src/cli/production-plan.ts <id> [--quality q] [--shot S] [--json]` prints the plan and writes nothing.
  [ADR-047](docs/production/adr/ADR-047-derived-scenes-explicit-shots.md), `docs/production/SCENES_AND_SHOTS.md`.
- **X6: visual QC coverage.** A coverage map of 27 visual failure kinds (`src/engines/qc/coverage.ts`), two report-only
  checks (`cameraContinuity`, `alphaStats`) that production QC does not call yet, and the visual-evidence register
  (`npx tsx src/cli/visual-evidence.ts check|add`). The camera limits are in `src/core/style.ts` and
  docs/VISUAL_BIBLE.md; `docs/production/VISUAL_QC.md`.
- **X7: engine activation.** One run-mode resolver (`src/core/run-mode.ts`), and every engine manifest says how its
  engine is switched (`activation`); `fae engines` shows it, and an engine in `config/engines.json` that the file cannot
  switch is refused. [ADR-048](docs/production/adr/ADR-048-engine-activation.md).
- **X8: one canonical hashing module (`src/core/canonical.ts`).** No stored hash changes; the physics `canonicalJson`
  error names the path of the value it refuses. [ADR-049](docs/production/adr/ADR-049-canonical-hashing.md).
- **X9: a generated body is reused only when its generator sources match (`source.key`).** Fixed on the generator path
  (`character generate`, `character e2e`); the production path (`ensureGeneratedBodies`) is still open and handed to
  X17.
- **X10: Part V carryover re-measured at this head.** `docs/production/CHARACTER_CARRYOVER.md` (H1 is still open on the
  default stack); probe `src/cli/character-sequence.ts`.
- **X11: testbeds and the camera-rig matrix.** New testbeds `testbed-production-film` (5 shots, 10 s) and
  `testbed-lighting-matrix` (4 shots), checked by `tests/testbed-scenarios.test.ts`; `tests/camera-rigs.test.ts` tests
  the camera rigs in the runtime.
- **X12: continuity check.** `src/pipeline/continuity.ts` and `npx tsx src/cli/continuity.ts <id> [--json] [--resolve]`:
  it fails only on a broken invariant (a character's identity, a set that does not reproduce) and lists the changes
  between shots for review. The production QC stage does not run it yet (X17). Measured: with the per-shot seed,
  consecutive shots of one scene get different sets (left to the owner); `docs/production/CONTINUITY.md`.
- **X13: the character plan from production data, validation mode only.** `src/pipeline/character-plan.ts` runs behind
  `FAE_CHARACTER_DETAIL` (default `disabled`) and is refused for ARCHIVE 001–003; nothing is handed to a renderer, and
  both renderers still draw every character at full detail.
- **X15: architecture review across stages.** `docs/architecture/` (README, STAGE_I_REVIEW, STAGE_II_REVIEW,
  STAGE_III_REVIEW, CROSS_STAGE_WEAKNESSES): 33 weaknesses W1–W33 (2 fixed, 4 partial, 10 planned, 4 still open, 6
  needing reproduction, 7 deferred).
- **X16: one render-backend registry (`src/pipeline/render-backends/`)** for the render stage, the job planner, the shot
  renderer and backend QC; no behaviour changes. [ADR-046](docs/production/adr/ADR-046-render-backend-interface.md).
- **Q1: rehearsal of a whole run on a scratch copy of `testbed-temporal-reference`** (preview, `--audio none`, through
  compose, QC and register; the film is silent and never approvable). Fix: the QC thumbnail frame stays inside its shot
  (`thumbnailFrame`, test `tests/qc-thumbnail.test.ts`).

### Stage III Part VI: what stays off, and what this release does not include yet

- **Off by default or validation-only:** frame persistence (`frames.persist` is `none` on every tier; `--frames png` per
  run); the ProRes master and MP4 tags (opt-in, refused for ARCHIVE 001–003); the poster time (optional); `hevc`
  (refused, P6-O1); `--audio none` (never approvable); the character plan (`FAE_CHARACTER_DETAIL`, default `disabled`);
  the continuity check, `cameraContinuity` and `alphaStats` (commands and reports, not production QC); the character
  production contract (not called by a run); the Jolt solver (`--solver jolt` only; Rapier stays the default); the
  `fail-fast` policy (no option selects it); the `delivery` CI job (manual).
- **Not included:** X14 (renderer measurements on Blender 5.0.1), X17 (run wiring of X2, X12 and X13: the preparation
  call, a preflight check, the QC checks and the run records), X18 (architecture guards and the preflight boundary
  repair), X19 (scenario evidence A to F), X20 (one architecture overview, a generated map and the cross-stage
  acceptance record), and WP11 (final documentation, gates, the activation of frame persistence and the version 0.17.0).

### Stage III Part VI, Section 6: optional Jolt solver adapter

Decision (Section 6.4): adopt Jolt Physics through an isolated, optional adapter; Rapier stays the default
([docs/physics/JOLT_ADAPTER.md](docs/physics/JOLT_ADAPTER.md),
[ADR-034](docs/physics/adr/ADR-034-jolt-adoption.md)). No production default, flag or output changes.

- `jolt-physics` 1.1.2 (MIT), pinned exactly under `optionalDependencies`. It is loaded only by the dynamic import
  in `loadJolt()`, which retries a failed load and discards a module that failed inside WebAssembly. The dependency
  report lists optional dependencies.
- `src/engines/physics/adapters/jolt.ts`: `joltAdapter` behind the existing `SolverAdapter` interface.
  - Honest capabilities: no reduced-coordinate joints, cloth or FEM soft bodies; not cross-platform deterministic.
  - Its own refusals before the first step:
    - mixed sensor and solid colliders on one body;
    - colliders of one body on different layers;
    - a kinematic triangle mesh;
    - revolute limits wider than a turn;
    - more than 10 240 bodies;
    - an initial velocity above Jolt's caps.
  - Every inexact mapping is a warning in the result.
  - FAE's friction and restitution rule per contact and per collider.
  - Convex radius 0, gyroscopic force on, a restitution threshold of 0.1 m/s and 1 mm allowed penetration.
  - Bit-exact snapshot and restore, including time-windowed joints.
  - Every WebAssembly object freed.
  - A collision step whose contact manifolds reach Jolt's capacity (10 240) stops the run with an error. Jolt drops
    the contacts past it without reporting them: on a flat grid of 50 × 50 cubes, 399 fell through the floor.
- `simulate` disposes the instance when a run fails part way, for every adapter. Three failed Jolt runs had held
  61 MB of Jolt's fixed heap.
- `src/engines/physics/solvers.ts` (`SOLVERS`, `DEFAULT_SOLVER = 'rapier'`, `solverAdapter`). The optional
  `SolverAdapter.refusals` member and `refusalsOf`.
- The physics CLI's `bench` and `run` take `--solver rapier|jolt`. `bench` lists a scenario the solver refuses as
  REFUSED, with the reasons. `--solver` without a name is an error.
- Physics engine contract 1.0.0 → 1.1.0 (additive). The engine version 0.2.0, which every Part I fingerprint hashes,
  is unchanged, as is every Rapier result.
- `tests/physics-jolt.test.ts` (38 tests). Jolt runs 10 of the 15 benchmark scenarios and passes all 10, with the
  Rapier tests' tolerances, and refuses c2, e1, e2, f1 and f2. Recorded open difference: a 40-box rubber pile settles
  more slowly in Jolt than in Rapier.
- Resource registry: `jolt-physics` moves to ALREADY AVAILABLE (optional, opt-in). The global audit, cross-stage
  dependencies and roadmap counts are updated.
- Controlled benchmarks, Jolt against Rapier (Section 6.3): `scripts/physics-audit/jolt-vs-rapier.ts`, one command,
  writes `docs/physics/benchmarks/jolt-vs-rapier.json`; results and findings in
  [docs/physics/JOLT_ADAPTER.md](docs/physics/JOLT_ADAPTER.md). Measured, not changed: Rapier silently caps speeds at
  400 m/s (and about 0.25π/dt rad/s); Rapier's CCD flag changed nothing in the tunnelling sweep, while Jolt tunnels
  through a 5 mm wall from 30 m/s without CCD and stops with it; Jolt fails P04 on a ten-link maximal chain and,
  through the adapter, is 4 × slower than Rapier on a 1000-cube pile, a third to a half of it in the adapter's
  JavaScript contact listener; P02 reads Rapier's engine-reported penetration, which in a 200-cube pile
  is up to 25.5 mm where the geometry overlaps 3.4 mm; the Rapier adapter's `restore` does not validate a snapshot (a
  cut or foreign snapshot ends in a `TypeError`), where Jolt's refuses all four corrupt cases. No solver default,
  flag or output changes.
- Decision record for Section 6.4: [ADR-034](docs/physics/adr/ADR-034-jolt-adoption.md).
  - It was renamed from `ADR-034-jolt-adapter.md` before it reached `main`, and now draws on the controlled
    benchmarks and the verification of the adapter.
  - The outcome is outcome 1: adopt through an isolated adapter.
  - It states what stays the default (Rapier, on every path), how Jolt is selected (by name only) and its documented
    limitations.
  - It lists the engineering conditions, and the owner's approval, needed to change any default.
  - It records the follow-ups on the default path that the comparison found.
- `docs/physics/TECHNOLOGY_AUDIT.md` has a new "Part VI re-evaluation" section:
  - version and licence re-checked from the files;
  - Part I scenes against Part VI;
  - corrections to the Part I matrix;
  - maintenance;
  - verdicts.

  The Part I and Part II sections are unchanged. The physics and global roadmaps mark the Jolt item delivered.
  `docs/DEPENDENCIES.md` lists the licence components of the shipped WebAssembly. No solver default, flag or output
  changes.

### Automated review, fifth round

- `head_export.py` imports `vertex_labels` from the character engine's folder and takes that folder off `sys.path`
  again, so the Blender session's path is left as it was; a `vertex_labels` imported from anywhere else first is
  refused with an `ImportError` instead of being used. No output, version or cache key changes. Test:
  `tests/head-export-import.test.ts` (both cases failed on the old file).
- Exchange check: `nearestMap` stopped after its widest grid cube (32 cells, 0.32 m) even when its only candidate lay
  farther than the cube reaches, and returned −1 with nothing inside it; it now compares every source in that case.
  Test in `tests/exchange.test.ts` (failed on the old code).
- `faceNormals` and `faceCos` (skin-contact correctives) share one `faceCross` helper instead of two copies of the
  edge and cross-product code; outputs are bit-identical (checked over 40,000 random faces, a degenerate one included)
  and timing is unchanged.
- Image reader: `pixFmtInfo` read the digits before `le`/`be` in a pixel format's name as the depth of a component, so
  `rgb565le` reported 65 bits, `rgb444le` 44, `ayuv64le` 64 and `nv20le` 20. The `le`/`be` names whose number counts
  the bits of a pixel or has one digit for each component (rgb and bgr 565, 555 and 444, ayuv64, xv30, xv36, nv20) now
  give the depth of their deepest component as `ffmpeg -pix_fmts` lists it (6, 4, 16 and 10 for those four); names
  without `le`/`be` (rgb8, rgb4, monow and the like) and the Bayer formats report 8 or 16 as before. No caller reads
  `bitsPerComponent` yet, so no output changes. Test in
  `tests/image-io.test.ts` (failed on the old code).
- Garment contact: `MeshBvh.nearest` returned null for a triangle exactly `maxDistance` away, although its search
  keeps a box at that distance: the first triangle at the limit lost the lowest-index tie-break against "no triangle
  yet". A point exactly at the limit is now within it. Only a query whose nearest point lies at exactly the limit
  changes; the garment, equipment and regression tests give the same results. Test in `tests/physics-garment.test.ts`
  (failed on the old code).
- Baseline tool (`src/cli/baseline.ts`): a `--frames` value that is not a whole number (`--frames abc`) is refused
  before the project is read. It became NaN, so no steady-state frame was timed and `baseline.json` recorded `null`
  frames per shot, with no error. Tests in `tests/cli-args.test.ts` (failed on the old code).
- Cycles temporal benchmark (`src/cli/cycles-temporal.ts`): a run whose directory exists is refused. The run id
  counts seconds and the directory was created with `recursive`, so a run started in the same second as another wrote
  the same scene, frame and report files. Test in `tests/cycles-temporal-run.test.ts` (failed on the old code).
- Hair dynamics: a sequence definition keeps its own copies of the head frames and body capsules. It read the
  caller's arrays in every step, so a frame the caller changed after the content key was made was simulated under the
  key of the unchanged frames. The copies keep every value: keys and results are what they were. Test in
  `tests/character-detail-dynamics.test.ts` (failed on the old code).
- Seated posture (`seatedLegs` in `src/engines/character/posture.ts` and `seated_legs` in the Blender acting
  library): a seat so far below the character's floor point that the knee would be more than a shin under the ankle
  (0.57 m below it for the test rig) is reported as too low to sit on. The shin tilt was the arc cosine of less than
  −1: NaN angles and no problem in TypeScript, so the staging check said nothing, and a `math domain error` that
  stopped the Blender build. Tests in `tests/posture.test.ts`, one of them running the Blender function with the
  system Python (both failed on the old code).
- Identity asset (`identity_asset.reference_pose`, Blender): a palm twist that six passes did not bring within
  0.06 degrees raises. The loop ended without a check, so a pose with the palms still turned was measured and exported
  as P0. The MakeHuman rig needs one pass per side (measured on Blender 5.0.1). Test in
  `tests/identity-asset-reference-pose.test.ts`, on a stand-in rig with the system Python (failed on the old code).
- Foot-contact and tablet-grip tools (`src/cli/foot-contact.ts`, `src/cli/grip.ts`): each reads its testbed from the
  checkout (`paths.testbeds`). They read `testbeds/…` through the working directory, so started from any other
  directory they stopped with ENOENT before measuring anything. Started from the checkout, nothing changes. Test in
  `tests/architecture.test.ts`: no tool in `src/cli/*.ts` passes a literal relative path into one of the repository's
  trees to `path.resolve` or a file read (failed on the old code).

### Dependency gate: fields npm reads from the lock

`node scripts/deps-report.mjs --check` now checks every value npm acts on in `package-lock.json`, `package.json` and
the project `.npmrc`, and judges the lock with npm's own arborist as well; `scripts/setup.sh` runs the gate before
`npm ci`, and CI and setup.sh run it with plain node, never through `npm run` (`npm run verify` starts it with node
too, but runs under npm itself). Where a bullet says what npm 10.9.9 did, that was run with `npm ci` against a local
mock registry. The repository's lock and package.json pass every rule and npm's own view unchanged.

- Lock entry fields: an entry may carry only the fields npm 10 and 11 write for a package under `node_modules`
  (`LOCK_ENTRY_FIELDS` in `scripts/lib/deps-checks.mjs`). npm reads an entry as the package's own manifest: npm
  10.9.9 `npm ci` ran a `scripts.postinstall` that only the lock carried, for a package with no install script, and
  the gate had passed it. `libc` passes (npm 11.11 and later write it; npm 10 reads it only in its platform check),
  `devDependencies` only on the root entry, and npm 12's `patched`, `packageExtensionsApplied` and
  `npmExtensionApplied` fail until they are reviewed.
- Flags are exactly `true` when present (npm writes no other value and reads any value by its truthiness). Dependency
  maps are objects of strings, `peerDependenciesMeta` an object of objects and `bundleDependencies` true or package
  names, on every entry and the root entry: npm makes a dependency of each item of an array or a string.
- An entry the root needs through dependencies that are not optional may not be marked `optional`: npm trusts that
  flag, and when such an entry failed to install (another platform), npm 10.9.9 `npm ci` removed the whole project
  directory. The flag and the maps are read as npm reads them: `optional: 1`, `optional: "false"` and an array or
  string map that makes a required dependency named "0" removed the project too, and are reported; a truthy
  `peerDependenciesMeta` `optional` is an optional peer, as for npm.
- Dependency specs are registry specs (`registrySpec`) in every lock entry, the lock's root entry, package.json's
  dependency maps and its `overrides`: values, `$<name>` references (they must name a dependency of package.json) and
  keys, whose own spec npm uses when their object has no `"."` value. npm 10.9.9 `npm ci` installed the URL, git or
  local copy named there in place of the registry entry the gate checked, and ran the install script of the URL copy
  and the prepare script of the git copy. `1.0.0-x.tgz` counts as the local file npm reads it as. The tests check
  `registrySpec` against npm-package-arg, as npm loads it, on every spec in the repository and on each kind of spec.
- An entry with `hasShrinkwrap` fails: npm 10.9.9 installed what the package's own npm-shrinkwrap.json named, not the
  lock's entries. An entry that declares a bundle (`bundleDependencies` true or an array that is not empty) needs its
  `BUNDLES` record whether or not the lock lists the bundled entries: npm 10.9.9 unpacked such a bundle, for a lock with
  no `inBundle` entry, and ran the bundled package's install script. An `npm-shrinkwrap.json` next to package.json fails
  (`projectProblems`): npm installs from it in place of the lock.
- npm's own view (`npmLockProblems`): the check loads the lock with the `@npmcli/arborist` of the npm that runs it
  (`npm_execpath`, else the npm next to node), never with a module from the project or its `node_modules`, and fails
  when the lock's dependency flags differ from the ones npm computes, when npm finds an error on a dependency
  (missing, a copy that does not satisfy the spec, a peer that resolves to its dependent's own copy) other than a
  missing optional one, or when npm cannot load the lock. It catches what the pure rules cannot: a peer that resolves
  to a nested copy while the outer copy is marked optional (npm 10.9.9 `npm ci` removed the project), a runtime
  dependency marked `dev` (`npm ci --omit=dev` did not install it), `peer`, `devOptional` and `extraneous` flags npm
  does not compute, and registry ranges the locked copy does not satisfy. No dependency is added. The check fails
  closed when npm's modules cannot be loaded, or load but cannot be used (docs/TECH_STACK.md); with the modules of
  npm 9.9.4, 11.21.3 and 12.2.3 it gave the same verdicts as with 10.9.9 on this repository and on three crafted
  locks. It also fails closed when npm's arborist loads but judges nothing: a tree without a package for every lock
  entry, a reset that leaves a flag unset, or a calculation that leaves a dependency of package.json extraneous or
  `dev` (a stand-in npm with an empty tree or no-op flag functions passed before).
- `scripts/setup.sh` ran `npm ci`, and with it every install script the checked-out lock names, without the gate
  that CI runs first: with a lock whose package came from a `file:` tarball, its postinstall ran. It now runs the
  gate before `npm ci` and stops when it fails. It uses the new `--check-lock` mode of `scripts/deps-report.mjs`,
  the same check without the docs/DEPENDENCIES.md comparison, so a stale document does not stop a session. An option
  the script does not know is an error (exit 2); it used to print the report and exit 0. Its Node check, which runs
  before the gate, reads `package.json` as JSON instead of with `require`: with a `package.json` folder holding an
  `index.js` (or a `package.json.js` next to such a folder), `require` ran that file as code before the gate failed.
- The success message says what was checked and no more. `docs/DEPENDENCIES.md` lists every rule, the order (the
  gate, `npm ci`, `npm run check`), and what the check does not cover: `bin` names, `engines`, `deprecated` text,
  whether a declared licence is true, the user and global npmrc and `npm_config_*` variables (`legacy-peer-deps`, for
  example), and what a tarball ships under its own `node_modules` (npm 10.9.9 left such a copy in place of the
  registry entry the lock nested at that path, and ran its install script when that entry had `hasInstallScript`),
  which needs only a newly published package, not a registry compromise.
- The project `.npmrc` may hold only reviewed settings (`NPMRC_SETTINGS`: `onnxruntime-node-install-cuda=skip`), with
  lines split and comments recognised as npm's ini parser does. npm applies that file to `npm ci`: with
  `registry=http://127.0.0.1:9/` there, npm 10.9.9 `npm ci` fetched the lock's registry.npmjs.org tarball from that
  host, while the gate passed and its message claimed registry.npmjs.org. `https-proxy`, `strict-ssl`, `cafile`,
  `${VAR}`, `script-shell` and `node-options` fail too; so does any setting not on the list.
- The gate runs with plain node (`node scripts/deps-report.mjs`) in CI, `scripts/setup.sh` and `npm run verify` (Q1),
  never through `npm run`: npm applies the project `.npmrc` to `npm run`, and with `script-shell=/bin/true` there
  `npm run -s deps:report -- --check-lock` ran that shell in place of the gate, printed nothing and exited 0, while
  `node-options` loaded a file into the gate's process. node reads no `.npmrc`, and the gate reports the line. The
  docs and by-hand instructions name the plain-node form; a check whose npm modules cannot be loaded says to run it
  with the node whose npm installs the project, or to set `npm_execpath`. `npm run verify` itself still runs through
  npm, so the `.npmrc`'s `node-options` reach its Q1 (a preload there made the gate exit 0 with no output): on a
  branch whose `.npmrc` changed, run the gate directly (docs/DEPENDENCIES.md).
- A lock whose root entry is missing or not an object fails. A `package.json` or `package-lock.json` that is not a
  JSON object, a lock without a `packages` object, an unreadable `.npmrc` or a null lock entry ends in one gate line
  and exit 1, not a stack trace (scripts/setup.sh shows only that).
- False positives, measured on the 59 locks of the earlier reviews that npm wrote itself (npm 9 to 12; other
  projects, and fresh locks of this repository): 42 pass; 15 failed on the old gate too (install scripts off this
  repository's allow-list, a workspace, unreviewed bundles, a package with its own shrinkwrap, a mock-registry URL);
  the new rules fail two more, both written with `legacy-peer-deps` on, which the check assumes off. A class this
  measurement missed: with its default settings npm writes a peer dependency the locked copy does not satisfy when it
  overrides a peer conflict (`npm warn ERESOLVE overriding peer dependency`, exit 0). The gate rejects such a lock,
  since `npm ci` resolves that peer again, and its message names the way out: settle the conflict in package.json (an
  `overrides` entry such as `{"y": {"p": "$p"}}`, after which npm 10.9.9 wrote the lock without the warning and the
  gate passed), and write the lock again. Two locks that npm 10.9.9 wrote for this repository, one keeping the locked
  versions and one from scratch, pass. The 976 distinct dependency specs in these locks and the repository's are
  registry specs for the gate and for npm-package-arg.
- Tests in `tests/deps-report.test.ts`: 27 are new and 5 changed; none was removed, and the changed ones expect more
  than before (exact problem lists in place of counts, the bundler's own line, `hasInstallScript: false` reported, more
  forms of import refused in the gate's scripts). Run against the old gate (50dbcfd, where a check that did not exist
  reports nothing), 26 of these 32 fail. Three more fail only because the function they test did not exist (the loader
  of npm's modules, twice, and the repository against npm's view). Three pass on the old gate by design: two must pass
  on any gate (every field npm writes, `libc` included; an entry reached only through optional dependencies, with a
  truthy optional peer) and guard against false positives that an unmerged draft of these rules had, and one keeps a
  50dbcfd rule, now with exact lists (an `inBundle` entry below a package that bundles nothing is an ordinary entry).
- Tests after the adversarial review of the gate, each failing on its code before the fix (511ad9a): the `.npmrc`
  rule, checked against npm's own ini parser on 20,000 generated texts, and through `--check-lock` and setup.sh;
  setup.sh and ci.yml run the gate with node before `npm ci` and never through `npm run` (with negative controls in
  `tests/ci-workflow.test.ts`); in a copy whose `.npmrc` sets `script-shell`, the `npm run` form exits 0 with no
  output (this pins npm's behaviour) and the node form exits 1 naming the line; the peer-conflict message and its
  way out; stand-in npms that judge nothing; the root-entry shapes; twelve unreadable inputs. Three expectations
  now follow the arborist the tests load, as each npm gives its own verdict (docs/TECH_STACK.md: from arborist 9.1.7,
  npm 11.6.3, a leftover optional peer is extraneous; npm 12 ignores a package's own npm-shrinkwrap.json); with npm 9
  and 10 they are unchanged. `tests/deps-report.test.ts` passes with the modules of npm 9.9.4, 10.9.9, 11.19.1,
  11.21.3 and 12.2.3.

### Automated review of pull request 7

- `npm run verify`, step F7: when `origin/main` cannot be compared, it no longer claims that no gated code changed. A
  skipped gated test then blocks the verdict (`skipAudit` in `scripts/lib/verify-steps.mjs`). Test in
  `tests/verify.test.ts` (failed on the old code).
- Runner: a run whose journal cannot be opened is recorded as failed and removes its interrupt handler, instead of
  staying `running`. A run whose final record cannot be written is reported as such (`RunRecordError`) and is not
  recorded as failed. Tests in `tests/run-lifecycle.test.ts` (failed on the old code).
- Runner: a run that renders only some shots (`only`, the option behind `fae render --shot`) and does not stop by the
  render stage is refused in the validate stage, before any work. The runner refused it only after the render stage,
  so the selected shots were rendered first and the run then failed. `fae render --shot` always stops after the render
  stage and is unchanged; only a caller of `runPipeline` could start such a run. A stop stage the runner cannot stop
  after at all (`audio`, `framing`) is refused earlier still, before the run records anything, with or without a shot
  selection (`assertRunnable` in `src/pipeline/runner.ts`, ADR-035). Tests in `tests/pipeline-shot-selection.test.ts`
  (failed on the old code).
- `FAE_OUTPUT_DIR` and `FAE_PROJECTS_DIR` are trimmed before use. Test in `tests/paths.test.ts`.
- Models: a cached file that differs from its pin stays in place until a verified download replaces it (atomic
  rename), also when downloads are off. A partial download older than one hour is removed even when its process id
  belongs to a running process (a reused pid). Tests in `tests/models-pinning.test.ts` (failed on the old code).
- Dependency gate: a bundled (`inBundle`) lock entry may lack `integrity` and `resolved` only when its bundle is
  reviewed and recorded in `BUNDLES` (`scripts/lib/deps-checks.mjs`: the bundler's version, `integrity` and
  `bundleDependencies`, compared as package names, and the bundled entries). npm 10.9.9 fetched an injected
  `inBundle` entry that its bundler does not bundle from the registry, with no hash from the lock, and installed it;
  the gate had passed it. An `inBundle` entry outside a reviewed bundle is now reported and checked like an ordinary
  entry. `docs/DEPENDENCIES.md` says what a bundle review must cover and what the gate still does not check. The lock
  bundles nothing, so its result is unchanged. Tests in `tests/deps-report.test.ts` (failed on the old code).
- `fae states`: a film recorded through `$FAE_OUTPUT_DIR` (an output directory outside the checkout) is no longer
  reported as "not in this container" while it is there. The command now resolves the recorded path
  (`resolveRecordedPath`) before it looks for the file, as `fae review`, `fae approve` and delivery already did. Test
  "states finds a film recorded through $FAE_OUTPUT_DIR, and still reports one that is gone" in
  `tests/paths.test.ts` (failed on the old code).
- `npm run verify`, step F6: an error vitest reports for a test file itself, such as a top-level `afterAll` hook that
  throws or times out, is listed and fails the step also when a test of that file timed out. `vitestAudit` dropped the
  error whenever a test of the file failed, so the failure counted as timeouts only; when the file then passed on its
  re-run alone, the step came out as "timeout-under-load" (blocked) and did not name the error. Test "an error of the
  file next to a timed-out test is listed and fails: it is not timeout-under-load" in `tests/verify.test.ts`, on a
  report shaped like real vitest 5.1.2 output (failed on the old code).
- `npm run verify`, step F6: an error that vitest's JSON report leaves out also fails the step next to a timed-out
  test, and is named: an error of a describe block (its `beforeAll` or `afterAll` hook threw or timed out) and an
  unhandled error or rejection, in any file. vitest 5.1.2 writes neither to its JSON report, so such a run counted as
  timeouts only; when the timed-out tests then passed on their re-run alone (which covers only their own files), the
  step came out as "timeout-under-load" (blocked). F6 now adds its own reporter,
  `scripts/lib/vitest-errors-reporter.mjs`, which writes these errors from vitest's reporter API next to the JSON
  report; `vitestAudit` lists them as file errors, and a missing or unreadable record of them is a fail. A timed-out
  test on its own is still timeout-under-load. Tests in `tests/verify.test.ts`, on reports shaped like real vitest
  5.1.2 output and on one real vitest run (failed on the old code).
- `npm run verify`, step F6: a timed-out test that also failed for another reason is a fail. `vitestAudit` looked for
  a timeout message anywhere in a test's joined failure messages, so a test that timed out and whose `afterEach` hook
  then threw, or that had a failed soft assertion before it timed out, counted as a timeout only and could come out as
  "timeout-under-load" (blocked). Every failure message of a test must now be a test or hook timeout. `verify.mjs`
  also removes the vitest report and the errors record of an earlier run before it starts vitest, so a file left behind
  never stands in for this run's record. Test "a timed-out test that also failed for another reason (an afterEach
  hook, a soft assertion) is a fail, not timeout-under-load" in `tests/verify.test.ts` (failed on the old code).
- `fae status`: a live run of another host or PID namespace is no longer reported as interrupted while its run lock
  is there but cannot be read: a read error (another user's lock, EACCES; EIO; EMFILE), JSON of another format, or a
  lock damaged after it was written. `dirLockHolder` gave `undefined` for such a lock, as for no lock, so
  `dirLockOwnerEnded` judged that the run no longer held its lock and had ended. It now gives `null` for a lock that
  the next run waits for, and a run whose pid this host cannot check has not ended while there is one. It gives
  `undefined` when there is no lock, and for an empty or cut-short lock that has stayed unchanged for 30 s (a damaged
  one included), which the next run takes over: `fae status` shows that run as interrupted, as the next run records
  it. A run records its `running` entry only once its lock is written whole, so an empty lock that is being written is
  never its own: the run is shown running only while the next run waits for that lock (`src/pipeline/dir-lock.ts`).
  `dirLockOwnerEnded` never decided a takeover: `withDirLock` waits for a lock it cannot read (a read error, or JSON of
  another format), and takes over an empty or cut-short one only through `halfWritten`, once it has stayed unchanged
  for 30 s. `fae status` writes nothing. Tests "reports a run of another host as running while its run lock is there
  but cannot be read (fae status)" and "shows a run of another host as the next run records it, also when its run
  lock has stayed unchanged for a minute (fae status)" in `tests/run-lifecycle.test.ts`, and "tells a lock that cannot
  be read from no lock" in `tests/dir-lock.test.ts` (failed on the old code).
- Lifecycle commands and a run lock that cannot be read: `productionPhase` reads such a lock as a run in progress
  (`in-production`), never as no run. `fae status` then prints `run: (not known)` with the lock's path. `fae cancel`
  refuses, writes no cancel request and signals no process, because it cannot tell which run holds the lock.
  `fae resume` is refused as for any run in progress. `fae queue cancel` cancels the queue job and says that no run
  was asked to stop. Tests "a run lock that cannot be read" in `tests/cancel.test.ts`.
- Render stage: once the render stops (another shot has failed for good, or the run was aborted), no new attempt is
  made, and no shot or retry that has not started starts: no browser is opened for it, and a Cycles render that was
  waiting for the Blender slot runs nothing in it. The retry loop in the old `renderStage` never asked whether the
  render stops (`runShotWorkers` checked it only before a worker took its next shot), so a shot whose attempt failed
  after the stop opened a new browser and rendered again, up to its third attempt, before the stage could fail. An
  attempt whose browser was still opening at the stop rendered, and a Cycles render waiting for the Blender slot (a
  retry, or a shot's first attempt) ran Blender once the slot freed. The stage now runs each shot as a job of the
  scheduler (`src/pipeline/scheduler.ts`, ADR-036), which decides this in one place. A job starts only once it holds
  every slot it needs (a browser slot, and for a Cycles shot the Blender slot), so a shot or a retry that still waits
  when the render stops never starts, and a failed attempt is not tried again. Such a job ends `cancelled`
  (`not started: …` or `not retried: the run stops after … failed`), or `interrupted` after an abort, in the run's
  `jobs.json`. Neither fails the shot; the stage fails with the failure or the abort reason that stopped it. What an
  attempt already running does depends on why the render stops. After an abort its job's signal ends it: an attempt
  whose browser opens after the abort renders nothing, a Three.js render stops at its next frame, and a Cycles shot
  that is still building its scene contract starts no Blender. A Blender render already running is not interrupted
  (`runBlender` takes no signal): the stage waits for it, and the attempt then ends with the abort. After another
  shot failed for good the stage's failure policy is `drain`: the attempts already running finish, including one
  whose browser is still opening and a Cycles shot that then starts Blender, and one that fails is not tried again.
  Tests in `tests/render-retry.test.ts` (fakes for the browser and the shot render), `tests/render-stage.test.ts`,
  `tests/scheduler.test.ts` and `tests/cycles-stop.test.ts` (the real shot render and Cycles render over a stand-in
  Blender).
- Render progress: the `overall` frame count and the ETA in the render log count each frame of a shot once. A retry
  renders the frames of its failed attempt again, and they were counted again, so `overall` went past the total
  (202/162 in the test) and the ETA, computed from the frames left, went negative. A Cycles retry keeps the frames of
  its failed attempt and does not report them again, so those frames still count once. The rendered shots and the
  saved state are unchanged. Tests in `tests/render-retry.test.ts` (failed on the old code) and
  `tests/render-stage.test.ts`.
- `fae retitle --rename` with `FAE_PROJECTS_DIR` set: the copy moves in the scratch tree, and the command now says so
  and names that tree. It no longer tells you to commit the move in the repository's `projects/`
  (`git add -A projects/`), where nothing changed. Test in `tests/paths.test.ts` (failed on the old code). The tree is
  compared by real path, so a `FAE_PROJECTS_DIR` that leads to the repository's `projects/` or `testbeds/` through a
  link still gets the git step for that tree, never "nothing needs committing". Test in `tests/identity.test.ts`
  (failed with the first version of this fix, which compared the spelling).
- `npm run verify` runs, and writes its report, where the system knows no home directory. `os.homedir()` throws when
  `HOME` is unset and the user has no passwd entry, and `scripts/verify.mjs` called it unguarded while it set up its
  path redaction, so it stopped with an uncaught `SystemError` before any step and wrote no report. It now redacts no
  home path then, as `localPlaces()` in `src/core/paths.ts` already did. Test "starts where the system knows no home
  directory" in `tests/verify.test.ts`, which runs `verify.mjs` with a throwing `os.homedir()` (failed on the old code).
- `npm run verify`'s report redacts a local path only where the path begins, never inside a longer path. Its
  `redact` had no left boundary, so the checkout `/work/fae` was also replaced inside `/mnt/work/fae/x`
  (`/mnt./x`), and a home directory `/root` inside the relative path `lib/root/x` (`lib~/x`). A path now begins
  where `BEFORE` in `src/core/paths.ts` lets one begin, or right after a colour code or a JSON escape (`\n`, `\r`,
  `\t`): tool output and the JSON report put those before a path, and a path there is still redacted. Test "redacts a
  path only where it begins at a path boundary" in `tests/verify.test.ts` (failed on the old code).
- `npm run verify`'s skip audit (F7) counts a change to a Blender-gated test file itself as Blender code. A branch that
  changed `tests/cycles-blender5.test.ts` or `tests/face-corrections-blender.test.ts` where Blender is missing got a
  local pass, although the changed test was skipped and never ran. Found while checking the gate's `.py` rule. Test
  "counts a change to a Blender-gated test file itself as Blender code" in `tests/verify.test.ts` (failed on the old
  code).
- `npm run verify` reads the GitHub repository from the origin remote only when its host is `github.com`. `githubRepo`
  looked for `github.com` anywhere in the URL, so `https://notgithub.com/acme/tool` or
  `https://example.com/github.com/acme/tool` gave `acme/tool`, and steps P2 and P4 read the CI runs, settings and
  rulesets of that unrelated GitHub repository instead of being skipped. Test "reads a GitHub repository only from a
  remote whose host is github.com" in `tests/verify.test.ts` (failed on the old code).
- `npm run verify`'s report redacts a local path that ends a sentence in the JSON record too. `redact` runs on the
  output of `JSON.stringify`, where the full stop after `in /work/fae.` is followed by the quote that ends the string
  or by an escape such as `\n`, not by whitespace or the end of the text, so the path stayed in the `.json` report
  (a vitest failure message, for one). Test "redacts a path that ends a sentence in the JSON report" in
  `tests/verify.test.ts` (failed on the old code).
- `npm run verify` reads a git proxy's `/git/<owner>/<name>` remote as a GitHub repository only when the proxy is on
  the loopback address (`127.0.0.1`, `localhost`, `[::1]`). Any host was accepted, so another server's
  `https://git.example.org/git/team/project.git` gave `team/project`, with the same effect on steps P2 and P4. Test
  "reads a local git proxy's /git/<owner>/<name> remote only on a loopback host" in `tests/verify.test.ts` (failed on
  the old code).
- `fae retitle` with the title a film already has asks for no fresh script approval. It printed "nothing to change"
  and then "the spec changed, so its script needs a fresh approval", while no field of the spec had changed, so the
  script hash an approval is bound to was the same and the approval still held. Test "retitle with the current title
  asks for no fresh approval; a new title does" in `tests/paths.test.ts` (failed on the old code).
- `fae retitle` that changes nothing writes no file. It still rewrote `project.json` in its own layout, so the
  `1.0` values of `projects/archive-001-the-last-signal/project.json` became `1` (a diff in a tracked file, under
  "nothing to change"), and wrote a `script.md` into testbeds that have none. Test "retitle with nothing to change
  writes nothing" in `tests/identity.test.ts` (failed on the old code).
- `npm run verify` reads the newer of two `ci.yml` runs for HEAD that were created in the same second for the same
  event. `created_at` has whole seconds, and `readCi` kept the run the GitHub API listed first, so the CI verdict
  described the older run when the API listed the lower id first; it now keeps the higher id, as `ciVerdict` does.
  Test "verify.mjs reads the newer of two ci.yml runs created in the same second, whatever order the API lists them
  in" in `tests/verify.test.ts` (failed on the old code).
- `fae stills` refuses an unknown `--quality` at once, naming the qualities, as `produce`, `render` and `queue` do. It
  looked the name up without a check and passed `undefined` to the renderer, which built the runtime, launched
  Chromium, failed with "Cannot read properties of undefined (reading 'width')" and then did not exit (still running
  after 5 minutes), since the browser it had launched stayed open. Test "stills refuses an unknown --quality before it renders, naming the qualities" in
  `tests/cli-commands.test.ts` (failed on the old code).
- `StepResult.status` in `scripts/lib/verify-steps.d.mts` is typed as the `Status` union (`pass`, `fail`, `skipped`,
  `blocked`, `not-run`), not as any string, so a TypeScript caller that writes a misspelled status such as `'passed'`
  no longer type-checks; `verify.mjs` is plain JavaScript, and `localVerdict` still rejects an unknown status at run
  time. Types only, no change in behaviour. The `@ts-expect-error` line in "never hides a failure of an optional step,
  and ignores optional skips and the CI and Graphify steps" in `tests/verify.test.ts` fails `npm run typecheck` with
  the old type (unused directive). A step row of `markdownSummary` takes the same `Status` type (it was any string as
  well; the table still prints an unknown status as it is): the `@ts-expect-error` row in "the Markdown summary puts
  the three verdicts first and never calls Graphify passed" fails `npm run typecheck` with the old type.
- A catalogue file that is empty, truncated or `null` is refused with its path ("<file>: not a catalogue ..."), like
  one of another schema or project. `readCatalogue` passed the text straight to `JSON.parse`, so such a file threw a
  bare "Unexpected end of JSON input" (or, for `null`, "Cannot read properties of null"), naming no file, from every
  record update. Test "refuses an empty, truncated or null catalogue, naming the file" in `tests/records.test.ts`
  (failed on the old code).
- A model cache this process cannot inspect (no permission on it, a link loop) shows the models as not cached instead
  of failing. `modelCached` let the `stat` error escape (only a missing file was handled), so `fae models status`,
  `kokoroProvider.available()` and with it narration preparation, and the QC intelligibility check stopped with
  `EACCES` or `ELOOP`. Test "modelCached reports a model it cannot inspect in the cache as not cached, and so does the
  Kokoro provider" in `tests/models-pinning.test.ts` (failed on the old code).
- Run end journal: a run that a signal ends while its finish waits for the record lock is recorded as it finished, not
  `interrupted`. The finish sets the run's end (stopped, succeeded, awaiting approval with its film, failed) and then
  waits for the record lock (an approval or another run's start holding it); a Ctrl-C then found the lock still held,
  and the handler's journal (`output/<id>/runs/<runId>/interrupted.json`) said `interrupted` whatever the entry said,
  so the next run recorded the finished run as interrupted. The journal now also carries the run's entry as it ended
  (`entry`), which `markInterruptedRuns` records whole; a journal without it is applied as before. The start's warning
  reads "an earlier run ended without recording its end" and names the status recorded. The same change as the run
  lifecycle's internal review (LC-7); `docs/production/adr/ADR-044-pipeline-seams.md` says so. Test "journals a run
  that a signal ends while its finish waits for the record lock as it finished, not interrupted" in
  `tests/run-lifecycle.test.ts` (failed on the old code: the next load recorded it interrupted).
- Locks on a host without a kernel boot id (macOS, Windows, the BSDs; Linux without `/proc`): a live holder is no
  longer taken for one of another boot after a step of the wall clock. There `bootId` is `t` and the boot time read
  off the wall clock (now minus `os.uptime()`, which the step does not move), so an NTP correction, a manual change or
  a resumed virtual machine of more than 10 s moved it as a reboot would. `bootsDiffer` then called the holder's boot
  another, and `staleDirLock` judged the holder ended before its pid was checked: `withDirLock` and `tryDirLockSync`
  took over a live run's lock, `dirLockOwnerEnded` let `markInterruptedRuns` mark a live run interrupted, and
  `sweepRecordTemps` removed a live writer's temporary file once the clock had stepped more than ten minutes forward.
  Two `t` ids now never name different boots; such owners are judged by their pid, as owners without a boot id are, so
  a lock left before a reboot whose pid a live process has since taken is waited for. Linux boot ids are compared as
  before (`src/pipeline/dir-lock.ts`). Tests in `tests/dir-lock-boot.test.ts`, which hide the boot id and step the
  clock one hour between holder and waiter (failed on the old code).
- `npm run verify`: a scratch directory that cannot be removed no longer stops the removal of the others.
  `removeScratch()` with no argument (what `cleanUpOnExit` calls at exit) stopped at the first `rmSync` that threw, so
  every directory after it kept its copy of the tree. It now tries them all, keeps each one that would not go listed for
  a later call, and throws the first error at the end (`scripts/lib/verify-run.mjs`). F12 holds one copy at a time, so
  verify itself never had a second copy to lose. Test "removeScratch() with no argument removes every other directory
  when one will not go, keeps that one listed, and throws its error" in `tests/verify.test.ts` (failed on the old code).
- `npm run verify` F12: another run no longer removes the scan copy of a run that is still going after the wall clock
  stepped forward. `scratchDir` removed a copy whose process was alive once its time stamp was an hour old (the rule
  for a pid that another process has taken since); a copy's time stamp stops moving when the copy is complete, so an
  NTP correction, a manual change or a resumed machine of more than an hour made a live copy look stale. Another verify
  run reaching F12 in the same checkout then removed it during the copy or the scan, and `gitleaks dir` reported "no
  leaks found" on what was left (it skips a path that is gone), so an untracked file with a token passed. On Linux the
  copy's name now carries its process's start time (`tree-<pid>-<start>-…`, from `/proc/<pid>/stat`) and a copy whose
  pid is a process with that start time is kept however old it looks; elsewhere, and for a pid with another start time,
  the hour rule stays (`scripts/lib/verify-run.mjs`). Test "a run still going keeps its scratch copy however old its
  time stamp looks after a step of the wall clock; a reused pid does not" in `tests/verify.test.ts` (failed on the old
  code: the live copy was removed).
- `npm run verify` F12: a copy of the tree that cannot be removed after the scan no longer replaces the scan's result.
  The error of `removeScratch` in F12's `finally` became the step's result (`blocked`, "verify.mjs error"), and F12 is
  not required in the full tier, so a run whose scan had found a leak ended with a local pass. The error is now recorded
  as a gap: a leak is a fail, a clean scan is `blocked`, and the copy stays listed for the exit handler to remove
  (`scripts/verify.mjs`). Test "F12: a copy of the tree that cannot be removed after the scan never replaces its result:
  a leak is a fail, no leak is not a pass" in `tests/verify.test.ts`, which runs F12 in a scratch repository with a
  stand-in gitleaks (failed on the old code: F12 was blocked).
- `npm run verify` F12: a copy of the tree that another run removes while the step runs is no longer reported as
  clean. `gitleaks dir` reports "no leaks found" for a path that is gone, and `copyListedFiles` makes the directory
  again for the files after a removal, so a copy removed during the copy or the scan passed with files that were never
  scanned (another verify run's `scratchDir` takes a live copy for one left behind when its pid names no process there:
  another PID namespace or machine sharing the checkout, or the hour rule after a step of the clock). After the scan F12
  now checks that every file it copied is still there (nothing else puts files in the copy, so one still there was there
  all along) and records a gap for the files that are gone: a leak is still a fail, otherwise the step is `blocked`
  (`missingFiles` in `scripts/lib/verify-run.mjs`, `scripts/verify.mjs`). Test "F12: a copy of the tree removed while
  the step runs (by another run) is never reported as clean" in `tests/verify.test.ts`, which removes the copy during
  the scan and during the copy (failed on the old code: F12 passed).
- `npm run verify` F12: a run no longer removes the scan copy of a live run in another PID namespace (a container that
  shares the checkout) or on another machine. `scratchDir` judged every copy by its pid in its own namespace, where
  that pid names no process or another one, so it removed such a copy at once (F12 of that run is now `blocked` by the
  check above, never a pass). On Linux the copy's name also carries where its pid names a process
  (`tree-<pid>-<start>-<space>-…`: 12 hex digits of the SHA-256 of the kernel's boot id and the PID namespace), and a
  copy of another space is removed only once it is an hour old; a name without it is judged by its pid as before
  (`scripts/lib/verify-run.mjs`). Test "a scratch copy of another PID namespace or machine goes by its age alone, never
  by what its pid names here" in `tests/verify.test.ts` (failed on the old code: the live copy was removed).
- `npm run verify` F6: `testStepStatus` now reports a vitest run with no exit code (a signal ended it) as `blocked`,
  whatever its report says, as `unfinished` does for every step. It reported a plain `fail` ("vitest exit null with no
  failed test"), or a fail for the report's failures or its missing report; the re-run of a timeout-only failure with
  no exit code was "failed again", a fail, when the caller gave it no `unfinished` reason. Step F6 already turned such
  a run into `blocked` before it called the function and always gives the re-run's reason, so `npm run verify` itself
  is unchanged; the exported function now keeps the rule on its own (`scripts/lib/verify-steps.mjs`). Tests "a run
  ended by a signal (no exit code) is blocked whatever its report says, never a fail" and "a re-run ended by a signal
  (no exit code) is blocked although no unfinished reason was given, never a fail" in `tests/verify.test.ts` (both
  failed on the old code).
- Models: a cached model file whose `stat` fails (a link loop, or a link into a directory this process may not search),
  or that this process may not read for its hash (no read permission), is replaced by a verified download instead of
  stopping model setup. `pinProblem` let the `stat` error and the read error of the hash escape (only a missing file was
  handled), so `fae models fetch` and every model load stopped with `ELOOP` or `EACCES` before the download that
  replaces the file, and `fae models verify` stopped instead of reporting it. It is now a problem like a mismatch
  ("cannot be inspected (ELOOP)", "cannot be read (EACCES)"): `fetchModel` downloads the file (or refuses with
  downloads off) and `verifyModel` reports it; a cache directory this process may not read or write still fails the
  fetch with that error (`src/integrations/models/models.ts`). Tests "replaces a cached file it cannot inspect (a link
  loop) with a verified download, and verifyModel reports it" and "replaces a cached file it cannot read with a verified
  download, and verifyModel reports it" in `tests/models-pinning.test.ts` (both failed on the old code).
- `npm run verify`: a command that exits while a process that left its group (one started detached) still holds its
  output no longer keeps `run` waiting. `run` stopped reading such output only on the timeout path, so with no
  `timeoutMs` it waited for as long as that process ran (for ever, for a daemon), and with a limit it waited to the end
  of the limit and reported a command that had exited in time as timed out. It now stops reading one second after the
  command has exited and no process of its group is left, with the command's own exit code; a process of the group
  that holds the output is still waited for and ended at the limit (`scripts/lib/verify-run.mjs`, docs/TESTING.md).
  Test "a command that exits returns although a process that left its group keeps the output open, with or without a
  limit" in `tests/verify.test.ts` (failed on the old code).
- Atomic writes: a write whose temporary file name is taken (another write with the same explicit `tag`) no longer
  removes that file. Its exclusive create failed and its cleanup then removed the other write's temporary file. That
  write's rename then failed and its update was lost, or, when a third write had taken the name in between, moved the
  third write's unfinished file over the target, so readers saw it cut short. A failed write now removes only a
  temporary file it created (`src/core/atomic-write.ts`); a file already under its name (a live write's, or one left by
  a crash) stays, and the write fails with `EEXIST`. Today's callers pass a tag with a random part or none, so they did
  not meet it. Test "never removes another write's temporary file when the same tag is taken, so that write still
  lands" in `tests/atomic-write.test.ts` (failed on the old code).
- Appearance: items whose `delete_verts` list MakeHuman helper vertices can be dressed again (female_casualsuit01,
  female_elegantsuit01, female_sportsuit01, male_casualsuit02, shoes01, shoes02, shoes06, so every end-to-end outfit).
  This was a regression from the code-scanning autofix merged in pull request 9 (894a9b9). It bounded the list in
  `appearance_gen.py` `main()` by the body's 13380 vertices. But `delete_verts` index the whole base mesh, helpers
  included (19158 vertices, the count `validateMhclo` already uses), so the dressing stopped with "delete_verts range
  13662 - 13837 outside 0..13379". The bound is now the vertex count of the base mesh the fitting indexes. As before
  the autofix, helper vertices stay out of the render mask, and an index outside the base mesh is still refused. Tests
  in `tests/appearance-delete-verts.test.ts`: two that run wherever python3 is installed, and a Blender test that
  dresses a generated body in shoes06 (heavy). All three failed on the old code.
- Models: `fae models fetch` no longer says that a cached file which differs from its pin is being replaced by a
  verified download when no download follows. The line came before the refusal with downloads off (`FAE_OFFLINE=1` or
  "models" disabled) and the refusal behind a proxy without `NODE_USE_ENV_PROXY=1`, so the output announced a
  replacement, then the fetch failed and left the file as it was. It is now logged after both refusals, just before the
  download line (`src/integrations/models/models.ts`; historical Graphify finding PR7-2). Model loads (Kokoro, Whisper)
  pass no log, so they printed neither line before and print neither now. Test "says it replaces a cached file that
  differs from its pin only when the download will run" in `tests/models-pinning.test.ts` (failed on the old code).
- Hair: the L1 (clumps) level's `resolvedPoints` counts the points its own collision pass moved; it reported the count
  of the L0 it was built from, so the L1 `clipping.resolvedPoints` in the stats of `npm run detail -- hair-export` was
  L0's (on the e2e-01 fixture with 120 guides × 16 children, `long`: 563, was 4 600). Positions, widths, tints and
  versions are unchanged (`src/engines/character-detail/hair/representations.ts`; historical Graphify finding PR1-1).
  Test "L1 resolvedPoints counts the points L1's own collision pass moved, not those of L0" in
  `tests/character-detail-hair.test.ts` (failed on the old code).
- Hair collision: a point at the centre of a radial solid (the head surface; less than 1e-12 m from it) is pushed out
  straight up to the surface plus the margin, as a sphere, capsule or ellipsoid already pushes such a point, and
  `penetration` and `touches` read it as inside, with the radius straight up. The ray from the centre has no direction
  there, so `projectInPlace` left the point inside the head, and at the exact centre `penetration` gave depth 0 and
  `touches` false. A radial solid with no surface straight up still leaves such a point where it is. Results for points
  1e-12 m or more from the centre are bit-identical (800 000 seeded points on the e2e-01 head and torso surfaces), so
  `COLLISION_VERSION` stays 1.5.1 (`src/engines/character-detail/hair/collision.ts`; historical finding C-24 item 6).
  Test "is pushed out straight up and counts as inside, as at the centre of a sphere, capsule or ellipsoid" in
  `tests/character-detail-hair-collision-edges.test.ts` (failed on the old code).
- Shot QC: a shot that asked for Cycles and fell back to Three.js is judged as the Three.js frames it is. The renderer
  came from the request alone (`render.backend`, else `backends.default`), so the isolated bright pixels of such a shot
  were path-tracing fireflies (an anomaly, with the Cycles explanation) instead of rasteriser content (an artistic
  finding). Production QC now gives `runShotQc` the run's shot state, and `shotQcContext` takes the backend that drew
  the shot (`drawnBy`: a record with no `backend` predates the hybrid pipeline, so Three.js); the shot-qc CLI reads it
  from `output/<id>/state.json` and judges a shot with no record by its request, as before (`src/pipeline/shot-qc.ts`,
  `src/pipeline/stages/qc.ts`, `src/cli/shot-qc.ts`, docs/SHOT_QC.md, docs/CONFIGURATION.md; Graphify review 15,
  R15-2). Only the class and explanation of the fireflies finding change; both classes are a WARN that never blocks,
  so no production readiness changes. Tests "production shot QC judges a shot that fell back by the backend that drew
  it, not by the default it asked for" and "classes isolated bright pixels in a shot that fell back to Three.js as
  content, by the shot state of the run" in `tests/cycles.test.ts` (both failed on the old code).
- Graphify ledger: `docs/reviews/GRAPHIFY_LEDGER.md` records every finding of Graphify's reviews of pull requests 1 to
  9, up to review 15 of pull request 7 (161 rows for 195 findings), with its classification, evidence and thread, the
  21 claims raised more than once, and the 11 rows (32 findings) still open: no classification on record, a STILL_OPEN
  with no fix, NEEDS_REPRODUCTION or an unresolved thread. Of review 15 (`59c1b09`), R15-2 is fixed in this pull
  request (the shot QC bullet above), and R15-1 and R15-3 repeat the false positives R14-4 and S11-5. 60 older rows
  of pull requests 1, 3, 4, 6 and 7 are classified with evidence taken at `1ec0dc8` ("Later" notes). Six of them were
  defects reproduced at HEAD: C-24 item 6, PR1-1 and PR7-2 are fixed in this pull request (the bullets above); C-24
  item 16 (which fingerprint layer an equipment part belongs to is the owner's decision), R8-P1-production-447 (the
  owner's decision) and R10 (fixed on the Part VI branch) stay open. Six rows (27 findings) whose text was not
  recovered stay NEEDS_REPRODUCTION. CLAUDE.md now says to read it before a triage and to add a row for every new
  finding. Format test in `tests/graphify-ledger.test.ts`.

### Internal review of the pull request 7 changes

- `npm run verify`, steps F10 and F11: an HTTP 5xx or 429 answer for the registry (npm's `E502` when the proxy cannot
  reach the host) and a TLS chain error count as "registry unreachable" (skipped, so the verdict is incomplete), as
  the DNS and connection errors already did. `npm audit signatures` through such a proxy was a `fail` (exit 1) while
  `npm audit` for the same outage was skipped. The reason of an npm error is now npm's error code and its first message
  line; it was the last line, which only names npm's log file. Test "an HTTP 5xx answer for the registry is "registry
  unreachable", and the reason is the npm error, never the log path" in `tests/verify.test.ts`, on captured npm 10.9.9
  output (failed on the old code).
- `npm run verify`, step P1: an untracked file that the steps read blocks it, as an uncommitted change to a tracked
  file already did. With a module under `src/` untracked and imported by a committed file, the full tier passed HEAD
  (typecheck included) although a clean clone of that commit fails to compile. `READ_BY_STEPS` in
  `scripts/lib/verify-steps.mjs` lists the paths: `src/`, `tests/`, `scripts/`, `config/`, `poc/`, `projects/`,
  `testbeds/`, `assets/` and the top-level `.ts`, `.js` and `.json` files. Any other untracked file is still a
  warning. Test "an untracked file that the steps read blocks P1: the steps would pass on code that HEAD does not
  contain" in `tests/verify.test.ts` (failed on the old code).
- `npm run verify`, the local verdict line: when the test step left no report (F6 blocked for want of ffmpeg, timed
  out, or no readable JSON), the line says "no test report (F6 blocked)". It said "no test skipped" although not one
  test had run, in the line meant for the merge commit or pull request body. Test "says "no test report" when the test
  step left none, never "no test skipped"" in `tests/verify.test.ts` (failed on the old code).
- `npm run verify`, the CI verdict: of the `ci.yml` runs for the HEAD commit, the runs of the current branch come
  first, and a run in which no required job ran (cancelled before any had a result) no longer hides another run of
  the same event. The newest run per event decided whatever its branch, so when the same commit was on two branches
  and a later push to one cancelled its run, the verdict read `incomplete` although the other branch's run was green
  (`ciCandidates`, `ciNoResult` and `ciVerdict` in `scripts/lib/verify-steps.mjs`). Test "prefers the run of the
  current branch, and a run in which no required job ran never hides one with a result" in `tests/verify.test.ts`
  (failed on the old code).
- `scripts/setup.sh`: the libx264 check reads ffmpeg's encoder list into a variable first, as the filter check does.
  `ffmpeg -encoders | grep -q libx264` under `pipefail` failed whenever grep exited at its first match while ffmpeg was
  still writing (SIGPIPE, status 141), and setup then stopped with "ffmpeg lacks: libx264" before `npm ci`: 19 of 20
  runs with the real ffmpeg 6.1.1 here, none of 20 now. Test "finds libx264 in a long encoder list and goes on to
  npm ci" in `tests/setup-script.test.ts`, which runs the script with stubs for ffmpeg, npm and npx (failed on the old
  script every time).
- `scripts/setup.sh`: a failed runtime build stops setup with "runtime build failed" and exit 1. The line was
  `npm run -s build:runtime >/dev/null && echo …`, and `set -e` does not act on the left side of `&&`, so setup went
  on, printed "setup complete" and exited 0 with `dist/runtime` missing or stale. Test "stops with an error when the
  runtime build fails, and never prints "setup complete"" in `tests/setup-script.test.ts` (failed on the old script).
- **`npm run verify`: a step that timed out left its processes running.** The time limit signalled only the command
  itself (`spawnSync`), so the vitest workers and the ffmpeg, Chromium or Blender a stuck test had started ran on
  after the report said "timed out", and an interrupted verify left its commands behind as well. Every command now
  runs in its own process group (`scripts/lib/verify-run.mjs`), and the whole group is ended at the limit (SIGTERM,
  then SIGKILL after five seconds), and gets SIGTERM when verify is interrupted (exit 129, 130 or 143). A process
  that left its group, a command that ignores SIGTERM when verify is interrupted, and a verify ended with SIGKILL are
  out of its reach. Test: "a command that runs past its limit is ended
  together with the processes it started" and the three after it (`tests/verify.test.ts`).
- **`npm run verify` F7: the change set missed moved files, names git quotes and the first local change.** It read
  `git diff --name-only` and `git status --porcelain` line by line. A file moved out of the Cycles backend was listed
  at its new path only, a name with a non-ASCII character or a space came quoted with escapes, and trimming the
  output took the status column of the first entry, so an unstaged edit lost the first letter of its path. In each
  case F7 saw no Blender change and passed with a skipped Blender-gated test. The change set is now read
  NUL-separated (`-z`), with `--no-renames` and both paths of a renamed entry, and git output is no longer trimmed
  at its start. Tests: "reads git paths NUL-separated: the first status column stays, a rename gives both paths, no
  path is quoted" and "the change set of a real repository names a moved, a non-ASCII and a spaced path, so F7
  blocks on each".
- **`npm run verify` F12: the scan of the tree left out every file whose name git quotes.** The files to copy for
  `gitleaks dir` came from `git ls-files -co` read line by line, where a name with a non-ASCII character, a double
  quote or a backslash is printed quoted with escapes. No such file exists, the entry was passed over, and F12 said
  "no leaks found" for an uncommitted file it had never scanned. The list is now read NUL-separated (`-z`), and a
  listed file that cannot be copied makes the step blocked instead of clean (a tracked file deleted in the working
  tree, a symbolic link and a nested repository have nothing to copy). Tests: "copies every file git lists under its
  real name, also one git prints quoted; ignored files stay out" and "is "no leaks found" only when both scans are
  clean and every listed file was read".
- **`npm run verify`: a command that gave no result was a failure with an empty reason.** A timed-out `npm audit`
  (F10, F11) went to `npmAuditStatus` with no exit code and came back `fail` with no reason; a timed-out gitleaks
  scan read "gitleaks exit null", a timed-out validation counted as an invalid spec, and a timed-out re-run of F6
  as "failed again when re-run alone". The verdict was `fail` (exit 1), the code for a defect in the code. A command
  that was not found, ran past its limit or was ended by a signal now blocks its step with that reason (`unfinished`
  in `scripts/lib/verify-steps.mjs`), so the verdict is `incomplete` (exit 2); a real failure next to it still
  fails. Tests: "a command that did not run to a result blocks its step with the reason: never a fail, never a pass"
  and "a re-run that gave no result is blocked: the tests neither passed alone nor failed again".
- **`npm run verify` E1: the end guard compared only the lines of `git status`.** A step that rewrote a file which
  was already modified or untracked, or wrote into an untracked directory, left every line as it was; and a commit
  made while verify ran left the tree clean at both ends, with a report that named the old commit for steps that
  ran partly on the new one. E1 now also compares HEAD, the staged changes and a SHA-256 of every changed or
  untracked file (those git reports, not the whole tree), and fails on a moved HEAD or other content. It still
  cannot see a git-ignored file, a change undone before the end, or a file over 16 MiB that keeps its size and
  time. Tests: "the end guard also fails on a moved HEAD, on other content behind an unchanged status entry and on
  other staged content", "fingerprints tell a rewritten file from an untouched one; a file over the size limit is
  compared by size and time" and "E1 fails when a commit is made, or a changed or untracked file is rewritten,
  while verify runs".
- **`npm run verify` exited 1, the code for a failed check, when it could not verify at all.** Outside a git
  checkout it called `process.exit(1)`; when `output/verify` could not be created or the report could not be
  written it died on an uncaught error: exit 1, a stack trace, no summary. It now exits 2 (`incomplete`) when it
  cannot run, also for an error of the script itself. When the report cannot be written the steps still run and the
  summary is printed with "the report was not written" in the local verdict line, as `incomplete` if the run would
  have passed (`withoutReport`); F6 is blocked when it has nowhere to write its own report. Tests: "exits 2, never
  1, when it cannot verify or cannot write its report; the summary is printed all the same" and "a run that could
  not write its report is incomplete when it would have passed; a failure stays a failure".
- **`npm run verify` F12: an interrupted secret scan left a copy of the working tree in the temporary directory.**
  The copy for `gitleaks dir`, untracked files included, was made under the system temporary directory and removed
  in a `finally` block, which does not run when the process is ended by a signal; nothing removed old copies. The
  copy is now made inside the checkout, in the git-ignored `output/verify/tree-<pid>-…`, and removed when the step
  ends and when verify gets SIGHUP, SIGINT or SIGTERM or stops on an error (`cleanUpOnExit` in
  `scripts/lib/verify-run.mjs`). A run ended with SIGKILL still leaves it; the next F12 removes the copy of a
  process that is gone. A leak that one of the two scans found is no longer dropped when the other could not run.
  Tests: "an interrupted process removes its scratch copy and ends its running command (cleanUpOnExit, as
  verify.mjs installs it)" and "a scratch directory is removed at the end of its step, and one left by a run that
  is gone is removed by the next".
- **`npm run verify`: a timed-out command could hold verify past its limit.** The process-group change above made
  `run` wait for the command's output to close. A process that left the group (started detached, as a daemon is)
  and inherited that output kept it open, so the call returned only when that process exited: 20 s in the test,
  never for one that does not exit. The limit it replaced (`spawnSync`) returned at the limit. `run` now stops
  reading the output one second after the SIGKILL of the group and returns the step as timed out
  (`scripts/lib/verify-run.mjs`). Test "a command past its limit returns although a process that left its group
  keeps the output open" in `tests/verify.test.ts` (failed on the old code: 20 s for a 1 s limit).
- **`npm run verify` E1: a `git status` that failed at one end read as a changed tree.** Its entries were then empty
  at that end, so every entry of the other end counted as added or removed, and E1 failed with "verification modified
  the working tree" (exit 1) although nothing had changed; a failed `git ls-files` at the start made the files inside
  an untracked directory read as other content in the same way. The end guard now compares only what git told at both
  ends: the status entries when `git status` was read at both, the content of the files fingerprinted at both
  (`endGuard` in `scripts/lib/verify-steps.mjs`). With no difference seen E1 is blocked (exit 2), as documented; a
  difference in what both ends read still fails it. Test "the end guard compares only what git told at both ends: a
  state it could not read is no difference" in `tests/verify.test.ts` (failed on the old code).

- Frame encoding (`ffmpegPipe` in `src/lib/media/ffmpeg.ts`, the host frame loop, the Cycles look grade): an encoder
  that exits before its input ended (a full disk, a kill, a binary that does not start) fails the shot with the
  encoder's own error: `ffmpeg exited <code>` and the end of its output, the error of the start, or
  `ffmpeg exited before its input ended` for an encoder that exits 0. The host frame loop removes its partial file. It
  used to end the whole process: nothing awaited the encoder's exit while a frame rendered (an unhandled rejection),
  and the pipe had no `error` listener (an uncaught `EPIPE`). The host frame loop also waited for `drain`, which a pipe
  whose reader is gone never gives. The run was then recorded as interrupted
  (`the process exited (code 1) before the run finished`), without the encoder's reason. `ffmpegPipe` now returns
  `write`, which both callers use: it rejects with the encoder's error. `run` with `input` and the exposure preview's
  PNG decode (`pngToLuma`) had the same unguarded pipe and no longer end the process either. A successful encode
  writes the same bytes as before (the same SHA-256 for a shot and for a graded shot, old code against new). Tests in
  `tests/ffmpeg-pipe.test.ts` (failed on the old code).
- Cycles look grade (`encodeGraded` in `src/engines/cycles/grade-stage.ts`): a frame that cannot be graded or written
  ends the encoder and the decoder, and waits for both, before the shot fails. The encoder used to be left waiting for
  input: the failure was reported, and the ffmpeg process kept the Node process alive after it. A decode that fails is
  reported in the decoder's words, `graded encode failed (decode <code>)` and the end of its output: that output was
  never read, so the message carried the encoder's statistics, and a decoder that could not be started was an `error`
  event without a listener, which ended the process. The test of the encoder's exit code that could never be true is
  gone (`ffmpegPipe` rejects on any exit but 0). Tests in `tests/ffmpeg-pipe.test.ts` (failed on the old code).
- glTF reader (`readGltf`): a buffer view's `byteStride` that glTF 2.0 does not allow is an error finding, and the
  asset is refused. That is a stride that is not a multiple of 4 from 4 to 252, one longer than the view's
  `byteLength`, or one shorter than the element of an accessor that reads through the view. The reader used any
  non-negative integer as the stride, so with `byteStride: 0` or a short stride it counted fewer bytes than a loader
  reads, and it accepted an accessor that reads past its buffer view (Three.js fails on such an asset). A stride longer
  than its view was accepted for a single element, and Three.js reads `count × byteStride` bytes, past the view. The
  310 `.glb` and `.gltf` files on the development container give the same result as before. Tests "refuses a
  byteStride outside the glTF range, or shorter than the element, instead of counting bytes with it" and "refuses a
  byteStride longer than its buffer view" in `tests/gltf-import.test.ts` (failed on the old code).
- `character gltf`: an external buffer or image that is not a regular file (a directory of that name, a socket, a
  FIFO, a device) or that cannot be read (a file without read permission) is an error finding in the report,
  `referenced by the asset and not readable as a file next to it (<reason>)`, with `not a regular file` or the error
  code as the reason, and the asset is refused with exit 1. The command read every listed name that exists. A
  directory named like a `uri` ended it with an `EISDIR` stack trace and no report. The read of a FIFO never ended.
  A link to a device was read as a file: `/dev/null` as an empty one, fingerprinted and accepted, and `/dev/zero`
  without end and into memory. A link to a regular file is read as before. Tests "the character gltf command reports
  an external file it cannot read (a directory, a socket, no permission) as a finding, never a crash" and "the
  character gltf command reads no FIFO and no device as an external file: a finding, never a read without end" in
  `tests/gltf-import.test.ts` (failed on the old code).
- Committed records (`withoutLocalPaths` in `src/core/paths.ts`): the checkout, the output directory and the home
  directory are rewritten also right before the punctuation that ends a sentence when whitespace, a closing bracket, a
  quote or the end follows it: `.)`, `!`, `?`, an ellipsis, `."`. Only a full stop followed by whitespace or the end
  counted, so "(in /home/user.)" or "at /home/user!" kept the path. `/srv/fae.bak` and `/srv/fae!x` stay: they are
  other names. Test "rewrites a directory before the punctuation that ends a sentence" in `tests/local-paths.test.ts`
  (failed on the old code).
- `npm run verify`, the report (`redact` in `scripts/lib/verify-steps.mjs`): a path is redacted also right before `}`,
  `>`, `|` and a colour code (`/home/user\x1b[0m` in coloured tool output), and before the punctuation that ends a
  sentence (`.)`, `!`, `?`, an ellipsis, a full stop and a quote), as in `withoutLocalPaths`. These kept the home or
  checkout path in the report. A path followed by `=` stays as it is, like `/home/user2`: `=` goes on with a longer
  name. Test "redacts a path before a closing brace or angle bracket, `|`, a colour code or the punctuation that ends
  a sentence" in `tests/verify.test.ts` (failed on the old code).
- `npm run verify`, the report: the home directory is redacted as HOME gives it and as the user database does
  (`os.userInfo()`), each only when it is an absolute path other than the filesystem root. With HOME empty or `/`,
  verify had no home directory to redact, and the user's own one stayed in the report (a fetch error naming
  `<home>/…`, for one). `redact` also leaves out a path that is the root once its trailing separators are gone: HOME
  `//` passed its length check and put `~` at every path boundary of the report. Tests "redacts the home directory of
  the user database when HOME is empty or the filesystem root" and "never redacts with a home directory that is empty
  or the filesystem root" in `tests/verify.test.ts` (both failed on the old code).
- `npm run verify` F7: the Blender gate (`GATES` in `scripts/lib/verify-steps.mjs`) also counts as Blender code three
  files the Blender-gated tests import or read outside the Cycles backend: `src/core/scene-contract.ts` (imported by
  `tests/cycles-blender5.test.ts`, and through `src/core/config.ts` by `tests/face-corrections-blender.test.ts`),
  `src/engines/character/characters.ts` (both, through `src/engines/cycles/contract.ts`) and the hybrid testbed's
  `project.json`, which `tests/cycles-blender5.test.ts` renders (`testbeds/`, or `projects/` should one exist there).
  A change to one of them with those tests skipped passed F7. The other files they import are still not listed.
  Test "counts what the Blender-gated tests import or read outside the Cycles backend as Blender code" in
  `tests/verify.test.ts` (failed on the old code). The gate also counts `config/render.json`, which both tests read:
  its `cycles.blender` is a Blender `findBlender` tries, so a change to it can decide whether they run, and
  `tests/cycles-blender5.test.ts` renders with its draft profile. Test "counts the render configuration the
  Blender-gated tests read as Blender code" (failed on the old code).
- Hair dynamics (`hairSequenceDefinition`): a sequence definition also keeps its own copies of the head surface, the
  head solids, the equipment containers, the parameters (the wind), the segment lengths and the frame rate, as it
  keeps its head frames and body capsules. The steps, the settled-start pre-roll, `collidersAt` and `childCollidersAt`
  read the caller's objects, so a neck radius, head surface, helmet, wind gust, segment length or fps the caller
  changed after the content key was made changed later frames, and every frame after `reset()`, under the same key.
  The copies keep every value: keys and results are what they were. Test "keeps its own head surface, head solids,
  containers, parameters and segment lengths" in `tests/character-detail-dynamics.test.ts` (failed on the old code).
  `childCollidersAt` also takes the strands' point count from the definition (`params.spec.points`, which the key
  covers), not from the caller's groom: a point count, or strands, the caller changed afterwards changed the
  children's widened container while a hood went up. Test "childCollidersAt takes the strands' point count from the
  definition" in the same file (failed on the old code).
- Secondary dynamics (`secondaryDefinition`): a sequence definition keeps its own copy of the sequence. The content
  key was made once, and the steps then read the caller's head and bone frames, body capsules (per frame and carried
  by a bone), accessories and tissue and ear anchors in every frame, so a value the caller changed after that changed
  later frames, and after `reset()`, under the same key. The copy keeps every value: keys and results are what they
  were. Test "keeps its own copy of the sequence" in `tests/character-detail-secondary.test.ts` (failed on the old
  code).
- Character tools: `character history` and `rollback` (`src/cli/character.ts`) read and record
  `config/characters/history/<id>.json`, and `fae characters export`, `measure` and `check` (`src/cli/main.ts`) write
  and compare the identities and measurements files, in the checkout (`paths.root`). They built these paths from the
  working directory, so started from any other directory `characters check` reported the identities file out of date
  and exited 1, `export` and `measure` stopped with ENOENT (`measure` after measuring every identity), and `history`
  listed no recorded versions. Started from the checkout, nothing changes (`history --record` still prints the history
  file relative to the working directory). The rule in `tests/architecture.test.ts` now also catches a repository tree
  named as the first segment of `path.join` or `path.resolve`, a path joined on `process.cwd()` and a literal relative
  path into a tree passed to a file write (`writeFileSync`, `appendFileSync`, `mkdirSync` and the like), scans
  `src/cli/commands/` as well, and names each place by file and line; test "`fae characters
  check` reads the identities file from the checkout, whatever the working directory" in
  `tests/character-visual-poc.test.ts`. Both failed on the old code.
- Committed records (`localPlaces` and `withoutLocalPaths` in `src/core/paths.ts`): the home directory is written `~`
  as HOME gives it and as the user database does (`os.userInfo().homedir`), each only when it is an absolute path
  other than the filesystem root, as `npm run verify` already did for its report. With HOME empty, `/` or `//`, no
  home directory was rewritten, and with HOME naming another directory, the user's own one was not: an error naming
  `/home/user/…` then kept it in `production.json`. `~/…` in a record is still read back from HOME's directory when
  it is usable (`resolveRecordedPath`), else from the user database's. A user database that knows no user (no passwd
  entry) adds nothing. `tests/operator.test.ts`, which keeps sources from reading the OS user name, lets
  `os.userInfo().homedir` through, and still catches `os.userInfo().username`. Test "writes the user database's home
  directory as ~ when HOME is empty, the filesystem root or another directory" in `tests/local-paths.test.ts` (failed
  on the old code).
- Committed records (`withoutLocalPaths` in `src/core/paths.ts`): the checkout, the output directory and the home
  directory are also rewritten before the punctuation that ends a sentence when `,`, `;`, `:` or `|` follows it, as
  in messages joined with `; ` ("cannot write /srv/fae.; no space left in /home/user!; …"). These kept the path,
  though each of those characters right after the directory's name already counted. `/srv/fae.bak`, `/srv/fae!x`,
  `/home/user2` and `.tar.gz` stay as they are. Test "rewrites a directory before sentence punctuation that `,`, `;`,
  `:` or `|` follows" in `tests/local-paths.test.ts` (failed on the old code).
- Committed records (`withoutLocalPaths` in `src/core/paths.ts`): a colour code (ESC) right before or after a local
  directory is a boundary, as in `redact` for the verify report. Playwright wraps each line of an error's call log in
  colour codes when colours are on (TERM names a colour terminal, also with the output piped, or FORCE_COLOR; not on
  CI), so a browser error line ending in the home directory ("cannot write /home/user") kept it in the render stage's
  detail. ffmpeg and Blender print no colour codes into a pipe (checked with Blender 5.0.1, also with FORCE_COLOR and
  PYTHON_COLORS); the change only matters for text that has them. Test "rewrites a directory next to a colour code
  (ESC)" in `tests/local-paths.test.ts` (failed on the old code).
- Committed records (`localPlaces`, `withoutLocalPaths` in `src/core/paths.ts`): a home directory that names the
  filesystem root another way (HOME `/.`, `/tmp/..`) or is a link to it no longer has `/` alone written `~` (`a / b`
  read `a ~ b`, and `~/…` was read back from `/`): such a HOME is unusable like `/`, so the user database's home
  directory is used, and the resolved spelling of a link is never the filesystem root. The default-places test no
  longer fails on a machine whose HOME names another directory than the user database. Test "never rewrites the
  filesystem root alone, however the home directory names it" in `tests/local-paths.test.ts` (failed on the old
  code).
- Render host (`RuntimeSession.open`, `src/engines/render/host/render-shot.ts`): a step after Chromium's launch that
  failed (an invalid quality profile, the page set-up, loading the runtime page or waiting for it) left the browser
  open. No caller got a session to close, and the open browser kept the process alive, so `fae`, which reports an
  error through `process.exitCode`, printed the error and did not exit (`fae stills <id> S01:1 --quality=bogus` was
  still running 45 s after the error, until stopped). `open()` now closes the browser when a later step fails and
  rethrows that step's error (a failing close does not hide it), for every caller of `open()`. The other Chromium launches (`runViewer` in
  `src/pipeline/appearance-compare.ts`, `threeProbe` in `src/pipeline/exchange.ts`) already closed theirs in a
  `finally` right after the launch. Tests in `tests/runtime-session.test.ts`: "a process whose open() fails after the
  launch exits on its own, with the error" (still running at its 20 s timeout on the old code; skipped where no
  Chromium is installed) and two with a stand-in browser that check the close (all three failed on the old code).
- Look-dev stills (`src/cli/lookdev.ts`): the quality argument was cast to a quality name unchecked, so an unknown
  name reached the renderer as an undefined profile: the helper built the runtime, launched Chromium and failed with
  "TypeError: Cannot read properties of undefined (reading 'width')". It now refuses an unknown name before it reads
  the project, with the message of `--quality` (`unknown quality "bogus" (draft, preview, high, final)`). The check is
  the one `qualityOpt` made, now `qualityArg` in `src/cli/command.ts` and shared by both. Test "lookdev refuses an
  unknown quality before it renders, naming the qualities" in `tests/cli-quality.test.ts` (failed on the old code).
- `fae exposure` with an unknown `--quality` answered "exposure previews run at draft or preview quality; final
  quality is for approved films", as if the typo were a known quality. An unknown name now gets the message of
  `--quality` (`qualityArg`); `final` and `high` still get the draft-or-preview rule. Test "exposure refuses an unknown
  --quality as unknown, and a known one other than draft or preview by its own rule" in `tests/cli-quality.test.ts`
  (failed on the old code).
- Look-dev, parity, reference and benchmark scripts (`src/cli/lookdev-story.ts`, `lookdev-cycles.ts`, `parity.ts`,
  `lookref.ts`, `baseline.ts`, `bench-render.ts`): each cast its quality argument to a quality name unchecked, as
  `lookdev.ts` did. An unknown name failed later and differently in each: "TypeError: Cannot read properties of
  undefined (reading 'width')" (`lookdev-story.ts`), "cycles.qualityToProfile has no profile for quality bogus" (four
  scripts) or a missing file (`bench-render.ts`). Each now refuses it first with the message of `--quality`
  (`qualityArg`). Test "the look-dev, parity, reference and benchmark scripts refuse an unknown quality, naming the
  qualities" in `tests/cli-quality.test.ts` (failed on the old code).

### Internal review of the run lifecycle and the stages

Defects an internal review found in the run lifecycle (locks, records, queue) and in the stage and command modules,
each fixed at its cause with a regression test that failed on the old code. No production output, default or engine
version changes.

- Run records: a live run started with another `FAE_OUTPUT_DIR` is no longer recorded `interrupted` by a run, or shown
  so by `fae status`, of the same project in this output directory. Such a run records its host with the other
  directory's salt and holds its run lock there, so `markInterruptedRuns` took it for a run of another host that does
  not hold the lock ("its process … ended without finishing the run"), and `fae resume` could then have resumed a run
  still in progress. A run is now also known as this machine's by the kernel boot id and the PID namespace its record
  carries (`ownerOfThisBoot` in `src/pipeline/dir-lock.ts`), and is then checked by its pid and start time, whatever
  host id it recorded. A boot time (the boot id of a machine without `/proc/sys/kernel/random/boot_id`) never names a
  machine, so there such a run is still judged by the run lock alone. Test "checks a run of this machine by its
  process whatever host its record names (a run of another output directory)" in `tests/run-lifecycle.test.ts`.
- Record lock: two writers of one `production.json` whose temporary directories differ now exclude each other. The
  lock was `<tmpdir>/fae-records-<uid>/<hash>`, and `os.tmpdir()` follows `TMPDIR`: a terminal and a cron or launchd
  job, a sandboxed shell, a unit with a private `/tmp` or two containers sharing a checkout took different locks, and
  the writer that had read the record first silently wrote the other's approval, review or history entry away. The
  lock is now the directory `.fae-record-lock-<uid>` beside the record, in the production's own directory (its real
  path), the one place every writer of the record shares; `.gitignore` ignores it and it is empty between writes. The
  trust rule is unchanged: the directory is used only when it is a real directory of this user that group and others
  cannot write (a link, another owner or a writable mode fails the write), so it stays per user and writers of
  different users still do not exclude each other. It is never made in a production directory that does not exist.
  A lock left in the old place by an older version is no longer read: it blocks nothing and is not removed, and a
  writer of an older version that is still running does not exclude a writer of this one, so let a run started before
  the update end first. `docs/production/adr/ADR-044-pipeline-seams.md` describes the place. Test "keeps the updates
  of two processes whose temporary directories differ" in `tests/records.test.ts` (failed on the old code: the second
  writer's entry was lost); the tests of the lock directory's place and trust rule are ported to the new place.
- Locks without a kernel boot id: a wall-clock step no longer makes a live lock holder look like one of an earlier boot.
  Where `/proc/sys/kernel/random/boot_id` cannot be read (macOS, Windows, some Linux sandboxes) the boot id is the boot
  time, the wall clock minus the uptime, and the uptime does not follow the wall clock: after an NTP or manual step of
  more than 10 s, a process started later computed another boot time than the one in a live holder's lock, took the
  run lock over (two runs of one project in one output directory) and recorded the live run interrupted; the queue and
  record locks used the same test. The automated review of pull request 7 found the same defect (the bullet "Locks on a
  host without a kernel boot id" above); the two fixes are kept as one: `bootsDiffer` never calls two boot times
  different, and `fromAnotherBoot` in `src/pipeline/dir-lock.ts` decides only on a kernel boot id. An owner with a boot
  time is checked by its pid and start time like any other, so where there is no start time to read, a lock whose pid a
  reboot gave to another process is waited for and removed by hand, as its message says.
  `docs/production/adr/ADR-044-pipeline-seams.md` says so. Test "never takes a live holder for one of an earlier boot
  when only the boot time differs (no kernel boot id, a clock step)" in `tests/dir-lock-boot.test.ts` (failed on the old
  code: the live holder read as ended); the two tests of an earlier boot run on every host, with a kernel boot id
  simulated.
- Run lock: a run that first finds the project's run lock unreadable (being written, or released and taken again at
  that moment) and then a live holder now fails at once with "another run of this project is in progress". The wait
  callback of `withDirLock` heard only its first look, so `runPipeline` ignored that unreadable lock, never heard of
  the live run, waited 60 s and then failed advising to remove the lock "if that run has ended", the lock of a run
  still in progress. It now hears of the first live holder it reads as well (and of an unreadable lock at most once
  before that), so a caller that will not wait for a live run still refuses it; `appearance.ts` may log its waiting
  line twice. `docs/production/adr/ADR-044-pipeline-seams.md` says so. Test "tells onWait of the first live holder it
  reads after a lock it could not read, so a caller can still refuse to wait" in `tests/dir-lock.test.ts` (failed on
  the old code: the callback never heard of the holder).
- Lock waits: the bounds of the run, queue and record lock waits are measured with a monotonic clock
  (`performance.now()`), not the wall clock. A clock stepped back by NTP or a resumed VM during a wait made it last that
  much longer: `withDirLockSync`, which blocks the whole thread, could hold a SIGINT or SIGTERM handler for the size of
  the step plus its 2 s, past a container's grace period; stepped forward, a wait ended early with a lock timeout.
  Test "bounds its waits by the time that has passed, not by the wall clock (a clock step during the wait)" in
  `tests/dir-lock.test.ts` (failed on the old code: a 200 ms bound lasted 5.2 s with the clock stepped back 5 s).
- Run end journal: a run that a signal ends while its finish waits for the record lock is recorded as it finished, not
  `interrupted`, a registered film awaiting approval among them: the same defect and the same change as the bullet
  "Run end journal" under "Automated review of pull request 7" above, found independently and kept once (the journal's
  `entry`, which `markInterruptedRuns` records whole). `docs/production/adr/ADR-035-production-lifecycle.md` and
  `ADR-044-pipeline-seams.md` say so. Test "journals a run that a signal ends while its finish waits for the record lock
  as it finished, not interrupted" in `tests/run-lifecycle.test.ts` (failed on the old code: the next load recorded it
  interrupted).
- Run start: a run that fails before it is recorded (a damaged `state.json`, a missing spec, a host salt that cannot be
  written) no longer leaves its log file open. `runLocked` opened the run's log first and closed it only when the start
  record write failed, so every other early failure kept one file descriptor and an empty log file, one per job attempt
  in a long-lived `fae queue run`. The log is now opened after the loads, which log nothing. A damaged `state.json` is
  also named in the error, which said only "Unexpected end of JSON input" (`loadState` in `src/pipeline/state.ts`).
  Test "leaves no log file open when a run fails before it is recorded (a damaged state.json)" in
  `tests/run-lifecycle.test.ts` (failed on the old code: three failed runs left three log files open).
- Queue: a job left `running` by a queue runner that died is recovered when the runner's pid now belongs to another
  process. `claimNext` took a job for running while `process.kill(pid, 0)` succeeded, and after a reboot or a pid
  wrap-around that pid is often another process's: the job stayed `running` for ever and `fae queue run` printed "queue
  empty". A job now records the runner that claimed it as a lock records its owner (`runner`: pid, host, boot, PID
  namespace, start time), and a runner of this host is judged as a lock holder is (`staleDirLock`: another kernel boot,
  its pid gone, or its pid now a process started at another time); a runner's own jobs stay its own. A job claimed by
  an older version records no runner and, like a job of another host's runner, is still judged by its pid alone.
  `docs/ARCHITECTURE.md` and `docs/production/adr/ADR-035-production-lifecycle.md` say so. Test "recovers the job of a
  dead runner whose pid another process has taken since (a reboot, a wrap-around)" in `tests/queue.test.ts` (failed on
  the old code: no job was claimed).
- `fae render <id> --force=S01,S02` (without `--shot`) re-renders only the listed shots, as `fae produce` does. The
  render command passed `force: only ?? flag(args, 'force')`, and `flag` is true for an option given with a value, so
  the list became `true` and every shot was re-rendered (at final quality some 20 to 25 minutes). It now passes its own
  force only with `--shot` and lets the shared option parsing read `--force[=list]`; the render usage lists `--force`.
  Test "forces the shots --force lists, for render as for produce; --shot forces its own shots" in the new
  `tests/cli-run-options.test.ts` (failed on the old code: render passed `true`).
- Run summary: `fae produce` tells how to approve only a final-quality film, with its id ("after watching it, run: npm
  run fae -- approve <id> film"); a draft, preview or high film reads "for review only (a draft film cannot be
  approved)". The summary told every run that was not blocked to "run: approve <id> film", with `<id>` left as written,
  although `fae approve` refuses any film but a final one and the run records such a film for review only. Test "tells
  how to approve only a final film, with its id; a draft, preview or high film is for review only" in
  `tests/cli-run-options.test.ts` (failed on the old code: a draft film was told to be approved).
- Render stage: a shot that rendered but whose `state.json` write then failed (a disk full for a moment, an I/O error)
  is no longer handled as a failed render attempt. The write ran inside the attempt, so the scheduler rendered the shot
  again on a new browser (up to three attempts) and the run's render stats listed it, and counted its frames, once per
  attempt (`timing.json`, the history's timing); when every write failed, the error read as a failed render. The shot
  is now recorded after its attempt: a state that cannot be written fails it for good ("shot S03 rendered, but the run
  state could not be written: …", a disk full one recorded as such), and the stats count it only once it is recorded.
  Test "fails a shot whose state cannot be written once it rendered: not rendered again, not counted" in
  `tests/render-retry.test.ts` (failed on the old code: the shot was rendered again and the stage succeeded).
- Delivery: a film that another run composes over the recorded one while the package is made is no longer packaged.
  `fae deliver` checked the film's sha256 against the run's record and then, after reading the QC report and the spec,
  hard-linked whatever was at the film's path then: a run composing the same quality renames its new film over that
  path, and the package held a film QC never checked under the earlier run's README and manifest (re-delivering a run
  replaced the film of its earlier package the same way). The film is now placed in the package under a staged name
  and checked again there (a link or a copy no longer changes); a different one is removed and refused ("film on disk
  differs from the recorded one: … (it changed while the package was made …)") and never replaces the film of an
  earlier package. Tests "refuses a film another run composes over the recorded one while the package is made, and
  packages none" and "keeps an earlier package of the run whole when another run composes over the film while it is
  delivered again" in `tests/deliver.test.ts` (both failed on the old code: deliver packaged the other run's film).
- Production phase: the live run of another `FAE_OUTPUT_DIR`, when it is the latest run, now reads `in-production` in
  `fae status` of this output directory, not `interrupted`. The records kept it `running` (the fix above), but the
  phase took any latest run still recorded `running`, with no live holder of this directory's run lock, for one that
  had ended, so the phase line contradicted the history line, and `fae retire`, which `in-production` refuses, was
  allowed while it ran. Such a run is now checked by its process, as the records check it (this boot of this machine
  and this PID namespace, its pid and start time); any other latest run still recorded `running` reads `interrupted`,
  as before. Test "reads the live latest run of another output directory as in
  production, a dead one as interrupted (fae status)" in `tests/run-lifecycle.test.ts` (failed on the old code).

### Repository reorganization: verification, guards, documentation map

No production output, default, engine version or look approval changes. Merged as three packages and one
consistency commit, each merge commit recording its items, checks and the Graphify state.

- One verification entry point: `npm run verify` (`scripts/verify.mjs`; pure rules in `scripts/lib/verify-steps.mjs`,
  tested by `tests/verify.test.ts`) with three tiers: `--preflight` (read-only git, CI and GitHub settings), `--quick`
  (inner loop, never a gate) and the full run at the end of a stage. It gives three separate verdicts: local (pass,
  fail or incomplete; exit 0, 1 or 2), CI for HEAD (read with `gh api`; a job that never started is "blocked") and
  Graphify (always "not checked by this script"). Skipped tests are listed by name; when the branch changes the
  Cycles backend, `poc/` or Python files, a skipped Blender-gated test blocks a local pass; a failure that is only
  timeouts and passes when re-run alone is "incomplete"; an end guard fails the run if the working tree changed.
  Renders are not run until scratch isolation exists; gitleaks is used only from PATH or `$GITLEAKS`. Reports go to
  `output/verify/` with repository and home paths redacted.
- Quick test tier: `npm run test:quick` leaves out the heavy files listed, with reasons, in `tests/tiers.json`;
  `npm run test:changed` runs vitest's changed-file selection. `npm test` sets `FAE_TEST_TIER=full` itself, so
  `npm test`, `npm run check`, `npm run verify` and CI still run every file.
- `engines.node` is `>=22.12` (vitest 5 and vite 8 need it) in `package.json` and the lockfile root;
  `scripts/setup.sh` stops with a clear message on an older Node. Prettier also checks `scripts/*.mjs` and the `.mjs`
  and `.d.mts` files in `scripts/lib/` (no file needed reformatting). `npm run engines` delegates to
  `npm run fae -- engines`.
- Version rule: the `package.json` version is the newest numbered section of this changelog
  (`tests/version.test.ts`); it is now 0.16.0 (was 0.3.0).
- docs/TESTING.md is the verification inventory: levels and verdicts, every step with its command, tier, tool
  detection, skip meaning and measured time, the CI job mapping, the quick tier, the docs-only fast check and focused
  test commands per area. The docs fast check (verify step D1) runs `tests/docs.test.ts`, `tests/docs-images.test.ts`
  and the other files of one list, `DOCS_FAST_CHECK` in `scripts/lib/verify-steps.mjs`, kept equal to TESTING.md by
  `tests/verify.test.ts`. The CLAUDE.md comment on `npm run check` now says what it runs.
- CI guard: new `tests/ci-workflow.test.ts` (line-based, no YAML dependency) keeps the public-repository workflow
  rules: SHA-pinned actions; `persist-credentials: false`; top-level `contents: read` and no write grant; trusted
  triggers only; no `inputs`, `github.event`, `github.head_ref` or `env` expression inside a `run:` script; dispatch
  inputs in action inputs only after a validating step; the ci.yml job ids and dispatch-only `draft-film`;
  `deps:report -- --check` before `npm ci`; the gitleaks pin equal to `config/resources.json`; grouped Dependabot
  entries. Each rule has an inline negative control. `.github/dependabot.yml` groups GitHub Actions updates into one
  pull request.
- New `tests/python-syntax.test.ts`: a syntax check, not a compatibility guarantee. It parses and compiles every
  tracked `.py` file in one isolated interpreter call, without writing bytecode, with the Python of the Blender
  install pinned in `config/blender.json` when present, otherwise the system `python3` with
  `feature_version=(3, 11)` (best-effort). Skipped without Python.
- Licence provenance: the Cycles asset manifest still named the PoC locations of its fetch script and of the costume
  and materials code; it now names `scripts/fetch-makehuman.sh` and the Cycles backend's `blender/` folder. New
  `tests/asset-manifest-paths.test.ts`: every `fetch` and non-URL `source` must be a tracked file, and every asset
  with third-party files must name a fetch script (failed on the old manifest; inline negative control). No
  fingerprint or look approval changes.
- Test timeouts: `tests/shot-qc.test.ts` rebuilt a test image once per pixel in two tests (38.5 s and 36.6 s in
  CI); it now builds each image once, with the same 30 assertions (about 1.2 s for the file locally). The three
  multi-case hair-dynamics tests in `tests/character-detail-dynamics.test.ts` became one test per case (62 → 76
  tests) with every assertion, tolerance, `measure` tag and measured value unchanged.
- Documentation map: new docs/README.md lists every document by purpose, the 12 engine documents, the ADR register
  (001–033 written; 034 reserved for the Jolt evaluation; 035–044 reserved for Part VI in docs/production/adr/;
  next free number 045), the decision series and the naming conventions. New docs/character-visual/README.md labels
  01–05 as history and 06–09 as design records still cited. No document was moved.
- Docs guards (`tests/docs.test.ts`): backticked docs/ paths are checked; docs paths named in tracked code and
  config must be tracked files (allowlist entries need reasons, stale entries fail); relative links must resolve to
  tracked files or folders; every docs/*.md must be reachable from README.md (docs/production/ is exempt until
  Part VI writes its index). Two dead references found and fixed: a comment in `src/core/look/camera.ts` named
  docs/CAMERA_SYSTEM.md (now docs/CAMERA.md), and the piper note in `docs/resources/registry.json` named a VOICES.md
  of the upstream repository.
- Image-size rule: every tracked image under docs/ is at most 300 KiB; four 2026-12-04 sheets added before the rule
  covered all of docs/ are allowlisted by name in docs/ASSET_STRATEGY.md. New `tests/docs-images.test.ts` enforces
  it and fails on stale allowlist entries.
- Docs truth pass: docs/KNOWN_LIMITATIONS.md is the single living list for all engines (the five production-pipeline
  items moved there from docs/ROADMAP.md). GLOBAL_ROADMAP's addendum rules keep their wording with dated
  annotations. The Stage III (global stage 4) Part IV–VI statuses in GLOBAL_ROADMAP and physics/ROADMAP now agree
  (IV not accepted, V partial, VI in progress); no acceptance status was raised. The character-system README states
  the internal Stage 2 (global stage 3) closure status; the three superseded character limitation lists carry
  historical banners.
- Integration process written down in docs/DEVELOPMENT.md (branches and worktrees, integrating into main,
  releases): one open pull request per head branch; merge conditions (local verify, CI on the head SHA, Graphify
  review triaged and never reported as passed while pending); verdicts and skipped tests recorded in the pull
  request and the merge commit; merge commits only; post-merge sync by fast-forward or a plain merge, never a
  rewrite. New `.github/pull_request_template.md`. PUBLIC_REPOSITORY_SECURITY.md O1 and O2 recommend merge commits
  only, integration-render as a required check and auto-merge off, and record the settings read on 2026-12-14.
- Look-dev tools and PoC explained: docs/engines/render.md and character.md name `src/cli/lookdev-env.ts` and
  `lookdev-cast.ts` and link their dated sheets. New poc/README.md: `poc/character-visual/` is a Blender look-dev
  lab with the Blender-side tests, not production code.
- README: Node ≥ 22.12; `npm run check` described as typecheck + format check + all tests; `npm run test:quick` and
  `npm run verify` listed; the repository layout gains docs/ and poc/.
- Branches: the remote keeps `main` and the session branch only; merged work branches and worktrees are removed after
  each integration.

## 0.16.0 — Stage III Part V: character detail, face, eyes, mouth, hair (unreleased)

Validation only: the new `character-detail` engine defaults to `disabled`, `production-opt-in` is refused while
`PRODUCTION_STAGES_USE_CHARACTER_DETAIL` is false, and every mode but `disabled` is refused for ARCHIVE 001–003. No
production render, approved project, production hair or skinning default changes; LBS stays the default, DQS and
joint volume are not enabled. No new dependency, model or downloaded asset.

- New engine `character-detail` 0.3.0 (contract 2.2.0, additive; 0.2.0 / 2.1.0 at the first Part V commit),
  `src/engines/character-detail/`: canonical regions and
  coverage by worn items, per-component visibility (helmet, visor, hood, mouth), a render/simulation dependency
  graph, a whole-shot LOD schedule, content-keyed caches and shot plans (ADR-029, ADR-030); face, eye and oral checks
  on head geometry exported from Blender per jaw/gaze state, rig contracts (ADR-031); cover optics and iris
  measurement (ADR-033); a hair system (scalp, groom, strands/clumps/cards/envelope/hybrid with an underlayer,
  solids-win colliders, helmet and hood containers, approximate guide dynamics on a checkpointed timeline) and
  approximate secondary dynamics (ADR-032). CLI `npm run detail`. Documentation: docs/character-detail/,
  docs/engines/character-detail.md. The 0.3.0 bump changes only the engine's in-memory evaluation cache key
  (`detailKey`); shot plans are unchanged and no production fingerprint reads this version (engine changelog).
- Hair dynamics 1.3.0 and secondary dynamics 1.2.0 (Part V rounds A and C2; approximate, labelled
  `APPROXIMATION_LABEL`, no production consumer). Hair: settled start (a pre-roll at the frame-0 pose until still),
  root-to-tip interleaved constraints with 12 alternations, approximate contact friction at every contact including the
  inside of a helmet or hood (`CONTACT_FRICTION` 0.3, an estimate), a hood's face opening lets a point leave at its
  segment length; `friction` > 0 with the 1.2.0 constraint order is refused; `HAIR_DYNAMICS_1_2_BEHAVIOUR` reproduces
  1.2.0 bit for bit (34 of 34 scenario digests). Every case of {no item, helmet, hood} × {pitch 15°/30°/−20°, roll
  30°} × {short, long, afro} with a still head moves no guide point more than 0.001 mm a frame from frame 1, at 100
  and 400 guides; the pre-roll takes 9–40 frames per sequence. Worst segment length error after a one-frame jolt of
  60° and 10 cm: 0.11 % at 100 guides with no item (1.2.0: 177 %), 2.95 % at 400 guides with no item, and 59 % on one
  frame in a hood at 400 guides (the wall friction; friction 0 gives 9.6 %). Secondary: accessory chains stay out of
  the body capsules (frictionless) and start settled. docs/character-detail/adr/ADR-032-hair-system.md (amendment).
  *Corrected in the final review:* the settled-start claim is test-backed at 100 guides (the 36 cases, bound 0.01 mm a
  frame from frame 1); at 400 guides the test covers only the afro in the hood at pitch 15°, 30° and roll 30°, and
  other 400-guide cases do not all come to rest (docs/character-detail/CARRYOVER.md). The 0.11 % jolt figure is
  1.3.0's; with the defaults at cbfff51 (`bendingInBody: 'skip'`, a default since hair dynamics 1.5.0) the same jolt gives
  2.832 % (round R/R2's `frictionDepth: 'push'` default gave 2.409 %; the "Final review" bullet below).
- Hair geometry and validation pipeline (Part V round C1): commands `npm run detail -- hair-body | hair-export |
  hair-plan | hair-colour | hair-sequence` (`src/cli/detail-hair.ts`, each writing command needs a run mode),
  `blender/body_export.py` 1.0.0 and `hair/torso.ts` (torso collider), `hair/measures.ts`, `hair/pipeline.ts`;
  representations 1.3.0 (L3 hairline largest step 4.5–5° → 1.5° for long, bob and short; parting see-through cells
  1994/1985/881 → 0), groom 1.2.0 (afro front band coverage 0.660 → 0.711), collision 1.1.0 (hood container from the
  head surface plus clearance: minimum clearance −30.7 → +28.8 mm), per-style colour gains
  (`HAIR_RENDER_CALIBRATION` 1.0.0, `detail_views.py` 1.5.0: 20 of 28 style/level pairs within ΔE 3 of L0; bob,
  braid, buzz and short L2 and hybrid stay lighter than L0 at any gain). Afro L3 still reads as a mushroom with a brim.
- Deformation engine 0.4.0 (contract 1.4.0, additive; 0.3.0 / 1.2.0 at the first Part V commit, 0.4.0 / 1.3.0 in
  Round A, contract 1.4.0 in Rounds F and G; the version stays 0.4.0 because `configFingerprint` hashes it). Every new
  corrective is experimental and selected by version only; `DEFAULT_CORRECTIVES` (`tension-relax` 2.0.0 +
  `skin-contact` 2.0.0) and its output are unchanged, and the default configuration fingerprints are pinned in
  `tests/deformation-head-boundary.test.ts`.
  - Part V: H1's cause measured on the motion tracks (`skin-contact` 2.0.0 is continuous there but its iterated pair
    search amplifies the skin's motion); experimental `skin-contact` 3.0.0 (continuous, bounded gain; C10 mirror 337
    of 384) and probe functions (docs/deformation/TEMPORAL.md §9, ADR-028).
  - Round A: a written H1 criterion (`H1_CRITERION`, `h1Step`, `h1StepVerdict`; temporal probes 1.1.0;
    `npm run deformation -- h1`, `track --output-pairs`), `skin-contact` 4.0.0 (depth behind the partner's skinned
    surface, three fixed passes) and `tension-relax` 3.0.0 (continuous projection count). **No stack measured in
    Round A passes H1** (TEMPORAL §10.8): the closest, `tension-relax` 3.0.0 + `skin-contact` 4.0.0, fails one of
    seven probed steps (hip crease) and leaves more intersecting pairs than 2.0.0 on the tracks.
  - Round C (nothing committed): a smoothed partner normal passed H1 at every probed step but left more intersecting
    pairs than 2.0.0 on every track (§10.11). Round F committed it as experimental `skin-contact` 4.1.0
    (`normalSweeps`; 0 sweeps = 4.0.0 bit for bit); a second bounded effectiveness attempt found no stack that passes
    H1 and is at least as effective as 2.0.0 (§10.12). **H1 stays FAIL for the default stack**; no committed stack
    passes H1 and is as effective as the default.
  - Round G (head): the default `skin-contact` 2.0.0 has no head rule and moves head vertices where a limb or the
    torso intersects them (head fixture 7.73 / 12.59 / 21.26 mm at 5 / 10 / 20 mm overlap; one of 96 C10 poses,
    1.85 mm; 0 mm on the three measured tracks). Opt-in `skin-contact` 2.1.0 is 2.0.0 with head vertices pinned
    (head 0 mm on the fixture and on all 96 C10 poses). Part V output is unaffected because the detail engine never
    reads corrected positions (architecture test, `tests/character-detail-boundary.test.ts`); making 2.1.0 the
    default is an owner decision (§10.13). The first Part V wording, "no corrective moves the head region", was too
    broad.
- Motion (Part V rounds B1 and C2; engine 0.2.0, contract 1.0.0): the cup scenario completes 16 of 16 stages on
  e2e-01, e2e-02 and e2e-03 (scenario 1.1.0: a knee bend on e2e-02; the character engine's new grasp strategy
  `large-diameter` 1.0.0 and an approach raised to an 80 mm arc on e2e-03; digits measured as capsules on every
  stage). Recovery 1.1.0 does not re-lock a foot run whose edge would then slide (on e2e-03 that removed two
  foot-slide errors). e2e-02: no QC finding before or after recovery. e2e-03: 11 warnings raw, 6 warnings after
  recovery (all in the walk to the table), no error; the gait's foot.L creep (drift warnings 17.8 and 20.1 mm) stays.
  e2e-01 tracks are bit-identical; every cup-scenario cache key changes (the recovery version is hashed). Round H:
  recovery 1.2.0 keeps a re-locked run whose edge step slides only when, over the frames it changes, it removes more
  slide than it adds (by more than the recovery guard) and the worst slide falls (new synthetic test; e2e-01/e2e-02
  tracks and the e2e-03 recovered QC unchanged); the capsule test now uses its own box distance.
  docs/motion/README.md.
- Character engine: opt-in appearance correction profile `face-eye-oral@1.1.0` (`corrections` on an appearance
  spec; 1.0.0 was never released and is refused): eyeball target 13.0 mm, lid follow by Blender drivers, lid lining
  kept outside the eye over a gaze sweep, brow follow, bite, mouth pocket, tongue, hair jaw weights, brown iris
  recolour, lash tint. Without `corrections` the request hash, fingerprints, look-approval key and `dressed.glb` are
  unchanged (`tests/appearance-corrections.test.ts`; e2e-01 `dressed.glb` byte-identical). With it, e2e-01 and e2e-02
  have no FAIL or PARTIAL detail check (76 PASS, 1 NOT TESTED, 1 SKIPPED) and e2e-03 keeps two FAILs (narrow eye aperture, as without the profile); the 65° side
  close-ups read worse than without it (a dark or reddish band nasal of the iris). Round H adds the opt-in
  `face-eye-oral@1.2.0` (1.1.0 unchanged): lashes take the bone weights of the nearest skin vertex (lash specks above
  the lifted lid in side up-gaze gone) and down-gaze lid follow 0.5 upper / 0.4 lower (side down-gaze slightly wider,
  still narrow); detail statuses on e2e-01 and e2e-02 identical to 1.1.0; the nasal band is NOT fixed (a procedural
  caruncle was tried and dropped). Round L adds the opt-in `face-eye-oral@1.3.0` (1.1.0 and 1.2.0 unchanged, request
  hashes pinned): the eye-socket lining, which the 65° camera sees past the edge of the 13 mm eye and which the
  MakeHuman skins paint red, gets a second skin material slot whose base colour is the character's own median skin
  texel darkened 15 % (`socketSkin`); geometry unchanged, detail checks on e2e-01 and e2e-02 identical to 1.2.0. On
  e2e-01 the red band is gone and the front lookDown pupil no longer reads red; e2e-02 (dark lining already) is
  practically unchanged, and the band's width (a recess) remains. Round N adds the opt-in `face-eye-oral@1.4.0`
  (1.1.0–1.3.0 unchanged, request hashes pinned): the nasal socket lining is pulled at rest toward the eyeball
  (`socketPull`, target 0.6 mm off it), gated by the lid-lining gaze sweep against both eye shells, so no pulled
  triangle comes within 0.25 mm of the eye (or nearer than it already was) in any sweep pose. Nasal gap median e2e-01 2.34 → 1.3 mm, e2e-02 3.13 → 1.64
  mm; detail check statuses identical to 1.3.0 on both heads (aperture, intercanthal, lid clearance unchanged). In
  the side views the recess reads shallower and lighter (e2e-02's black crevice is mostly filled) but is not closed;
  the inner corner does not move. The front lookUp dark line along the lifted lid is the lash proxy's roots (ray
  cast), not a skin gap; unchanged. The Three.js appearance path loads and
  converts the body's second (socket) primitive with the skin preset (`tests/appearance-socket-primitive.test.ts`).
  `head_export.py` 1.3.0;
  `appearance_gen.py` `axis_for` reads the rest pose. The character engine version stays 2.8.0 because the motion
  engine's cup-scenario cache key hashes it (docs/engines/character.md).
  docs/character-system/HEAD_AND_FACE_GENERATION.md.
- Adversarial review before the commit (three reviewers, three verifiers; 21 findings, 17 confirmed and fixed, 4
  already fixed; ADR-032, Review). Hair: L1 clumps resolved against the head after resampling (render data
  before: 86 of 74 800 points inside, worst 3.9 mm; after: 0 in the test, the renders were not redone); curl turns from the helix pitch; groom and dynamics content keys from every
  field of a radial surface; edge-connected mesh pieces; L3 vertex budget. Hair dynamics 1.2.0: a virtual frame −1
  (no start jolt), containers per giving of an item (`id#n`), no crash on an item changed at frame 0. Secondary
  dynamics 1.1.0: exact damped-oscillator transition (Euler diverged), equilibrium start, ear radius validated.
  Code committed earlier in Part V: the visible transmission is no longer lowered by opaque occluders beside the
  line of sight; a transparent cover or stack at transmission ≤ 0.02 is opaque; a barely parted mouth is sealed
  (occluded, enclosed) at any distance, before back-facing and subpixel; oral checks without a tongue judge the
  teeth; `rig.axes` with nothing compared is NOT TESTED; shot-plan baselines simulate only items worn. Code findings
  got a regression test (those for the earlier-committed code were run against it and fail there); documentation
  findings were corrected in place.
- Hair correctness, round G: hair dynamics 1.4.0 and collision 1.2.0. The dynamics content key covers every
  collider input (`colliderKey`: container surface, open exits, solids, head surface, strands; collision version in the
  params; a property test over 21 single-field changes). Hood-up is an eased, bounded transition by default
  (`donning: 'eased'`, `containFrames` 15, `collarExit`): on e2e-01 at guide level long moves at most 14.4 mm a frame
  (p99 4.0), afro 27.4 (p99 7.9; most of it in the last two frames of the transition), short 1.0, with 0 points outside
  at the end; before, 282–452 mm a frame. `HAIR_DYNAMICS_1_2_BEHAVIOUR` and the new `HAIR_DYNAMICS_1_3_BEHAVIOUR` are
  bit-identical to the old code. The hood from the head surface keeps 30.000 mm of radial clearance at the real skin
  and root points (the nearest distance to the wall is smaller in places, down to 21.5 mm) and rests its collar on the
  shoulders and neck (-101.7 mm). New `head-turn` scenario (head on the neck, shoulders still). Not fixed: long-hair
  tips keep whipping after the head stops in `head-turn`; the afro settles non-monotonically after hood-up.
- Hair look, round G (validation renders only): strands render 0.24 mm wide (groom 1.3.0), card opacity is the
  strands' coverage and the cards are drawn as strand stripes (representations 1.4.0, `detail_views.py` 1.6.0), the
  curled-hair envelope is capped at its free edges (the afro's brim), braid strands lie on the head below the ear,
  garment collars stay colliders (torso 1.1.0), the hood can lie over the torso (collision 1.2.0, `over`), the LOD
  colour report adds a lightness distribution and a silhouette IoU (pipeline 1.1.0), and the colour gains are
  recalibrated (`HAIR_RENDER_CALIBRATION` 1.1.0: 20 of 28 levels within ΔE 3, eight listed with their measured
  floor). Not fixed: the afro envelope still reads as a mushroom (IoU about 0.7), strands across the braid's ear,
  strands below the hood's collar (docs/character-detail/VISUAL_VALIDATION.md, Hair, round G).
- Hair integration, round G: the correctness and look branches merged. Collision 1.2.0 hoodContainerFromSurface takes
  `over` (round G), `points` and `body` (correctness) together, in that order; the CLI hood passes all three. The hair
  dynamics key carries the `over` hood through the hood surface (key property test). Hair pipeline 1.2.0
  sequenceStrands: the L0 strands of a dynamics frame with the children against childCollidersAt (before, only the CLI
  did that). Not fixed: L0 children still flip 7–19 mm a frame at the hood of e2e-01 long and afro after the
  transition. For long the cause is the open-exit choice of the container itself (wall or below the collar, whichever
  is nearer), not the container/solid order: no solid within 9 mm of the flipping points. Two tried fixes were
  reverted (a 10 mm wall bias; the guide's side of the collar, which made the fixture's worn children flip 11–13 mm).
  Afro was not diagnosed.
- Hair dynamics rounds K and K2 (validation only): dynamics 1.5.0 and 1.6.0. In the `head-turn` scenario (head turns
  on the neck, shoulders still) long-hair tips kept whipping after the head stopped (e2e-01, 400 guides: up to 185 mm a
  frame from f36, 31.7 mm at f49). Cause, isolated by experiment: the shoulder capsules (without them the hair moves at
  most 1.2 mm a frame from f26); a rest target inside a capsule is turned into a slide over the shoulder, and
  follow-the-leader drags every later point of the strand with it. 1.5.0: no rest pull towards a target inside a body
  capsule (`bendingInBody: 'skip'`, default), friction takes its budget, carry and plane from one contact
  (`frictionContact: 'first'`), `settle()` throws on a non-finite state instead of reporting it converged, and an
  opt-in dynamic follow-the-leader (`ftlVelocity`). With the defaults the tips still do NOT settle (f36–49 at most
  144 mm a frame, f49 24.5 mm); with `ftlVelocity` 0.8 they do (f40–49 16.4 mm, f49 1.9 mm). 1.6.0 makes the settled
  start a fixed point when `ftlVelocity` > 0 (the pre-roll keeps the rest velocity); `ftlVelocity` stays 0 by default
  because at 0.8 and 0.5 an afro under a hood keeps moving 2.4–5.0 mm a frame after it goes up, and at 1.0 some tilted
  afro cases never come to rest. `HAIR_DYNAMICS_1_2_BEHAVIOUR` and `HAIR_DYNAMICS_1_3_BEHAVIOUR` stay bit-identical.
  Not fixed: the one-frame hood jolt at 400 guides (63 % segment error; friction 0 still gives 47 %, so it is not
  only friction), and the afro's late burst at the hood opening (2.25 → 1.20 mm, still non-monotonic).
- Hair round M, hood collar (validation only): collision 1.3.0. Two different implementations were both called 1.2.0
  on the round G branches; the merged one is 1.3.0. The open exits of a container are continuous at the collar and at
  the brim of the face opening (OPEN_CORNER, openCornerExit): 1.2.0 sent a point outside the wall to the nearest of the
  wall and just past an open side, and where they were about as near the result jumped (fixture sweep: 31.0 mm between
  points 0.1 mm apart; regression test). Now, for a < b < 4a, the result slides along a path of allowed places from the
  open side to the wall (at the face, along the wall to the opening's plane first). A point is put OPEN_CORNER.past
  (1 µm) past an open side, not the 1 mm margin (a point on the collar plane jumped 1 mm a frame). HOOD_CLEARANCE is
  documented as a radial clearance (the nearest wall distance is smaller, 21.5 mm on e2e-01, round G verifier).
  Measured on e2e-01, hood up at f10, L0 children: long after the transition (f25–f39) at most 3.1 mm a frame,
  ≤ 0.42 mm from f30 (before 7.4–18.9 mm from 1–11 points), f23–f24 9.6 / 9.3 mm (before 26.8 / 25.2); afro f25 3.6 mm,
  then the children move with their guides (≤ 1.9 mm, before 7.0–12.8 mm from 1–24 points; the afro flips were at the
  brim of the face opening). Not fixed: during the transition long children still move 9–23 mm a frame while their
  guides move 2–14 mm (f13–f16 worse than before); a per-child slack from each child's own guides was tried and dropped
  (no better on e2e-01, worse on the fixture). Strands below the open collar on the left shoulder: not attempted
  (docs/character-detail/VISUAL_VALIDATION.md, round M).
  *Corrected in the final review:* the afro children no longer move with their guides after the hood is up: round Q2
  measured f25 child 6.05 mm a frame against 2.37 mm for the guides, and round T (collision 1.5.0, its defaults) up to
  6.0 against 3.51 mm over f25–f39. Open, cause not traced (docs/character-detail/CARRYOVER.md).
- Hair round Q, hood collar path (validation only): collision 1.4.0. The collar path of `openCornerExit` stays inside
  the container: 1.3.0 went from K straight down to the collar plane, outside the wall where the hood narrows (round O
  verifier: 117 of 40 000 seeded points ended outside, up to 24.2 mm). Each place of that way down outside the wall is
  now moved level onto it (`levelWallPoint`); the face opening's fallback is continuous (1.3.0 returned C or the wall).
  0 results outside in the verifier sample, a 60 000-point sample up to 80 mm outside (1.3.0: 327, 35.6 mm) and the new
  24 000-point regression test (1.3.0: 145); results elsewhere are bit-identical to 1.3.0 (40 000 sample: 168 differ,
  51 of them held before, moved ≤ 1.04 mm). Continuity: the round M collar / brim sweeps unchanged (1.403 / 0.813 mm per
  0.1 mm step); far sweeps out to 80 mm at most 14.2 mm per mm on the band, as before. e2e-01 hood up: afro strand files
  byte-identical; long guides identical, children after the transition 3.09 → 2.74 mm (f29 / f30 +0.05 / +0.03 mm),
  transition frames mixed (f12 5.00 → 7.17 mm, f16 21.80 → 20.18), hood clipping f12–f21 +5 to +73 points, same worst
  distance. Not fixed: the jump where the nearer open side switches between collar and face opening (up to 113.6 mm on
  the fixture, since 1.2.0; no e2e-01 child projection near it). Two runs byte-identical
  (docs/character-detail/VISUAL_VALIDATION.md, round Q).
- Hair round Q2, two corrections to collision 1.4.0 (validation only): collision 1.4.1. (1) The collar path of
  `openCornerExit` gives the way down the wall (K → K0w, by its chord) and the way out along the collar plane
  (K0w → K0 → C) each its own share by length. 1.4.0 used the straight segment's share for both, so on a widened wall
  (the eased child wall) the result moved up to 3.7× faster than 1.3.0 at the same point (0.05 mm step on the e2e-01
  hood + 40 mm: 1.3.0 0.474, 1.4.0 1.750, 1.4.1 0.876 mm). Where K0 is inside the wall the results are 1.4.0's bit for
  bit; elsewhere on the collar path they move up to 7.2 mm (e2e-01 hood) to 18.1 mm (+ 40 mm). Worst step ratio on
  the + 20 / + 40 mm hoods, vertical: 1.3.0 16.4 / 14.0, 1.4.0 30.9 / 35.0, 1.4.1 19.3 / 18.3. A polyline arc length
  was tried and dropped (8× slower, cannot keep 1.4.0's results where K0 is inside the wall). (2) The face opening's
  fallback keeps every result inside again and jumps once, across the gap to the opening's plane. 1.4.0's continuous
  way left 5 855 of 200 000 points outside on a sphere that does not reach its opening (up to 30.7 mm); 1.4.1 has 0,
  with one 31.3 mm jump. Not reached on the e2e-01 hoods. Containment: 0 outside in 700 000 seeded points on each of
  the fixture, e2e-01, + 10 mm and + 40 mm hoods (1.3.0: 1 917–2 866). Tests: the continuity test's wall finder no
  longer starts the front sweeps 400–480 mm out (`penetration()` is 0 in the face opening). New sweeps on the hood
  widened by 20 and 40 mm: 1.4.0 2.436 / 2.722 mm per 0.1 mm step, 1.4.1 1.834 / 1.798 mm, bound 2.1. The fallback
  test runs on the sphere. e2e-01 hood up: afro byte-identical; long guides identical, children f12 7.17 → 6.89 mm,
  f15 17.73 → 17.32, f11 1.78 → 2.09, f13 9.61 → 9.90, f14 16.49 → 16.81, f20 17.31 → 17.63. The transition
  regressions against 1.3.0 do not shrink. Clipping f12–f21: +1 to +7 points against 1.4.0. Two runs byte-identical.
  Corrected in the round Q text: the test sweeps put 1 052 results outside with 1.3.0 (not 1 994); the brim ratio
  15.2 is not the band's largest (continuous face-path spots near the collar / face switch reach about 51 on the
  fixture, 41 on the e2e-01 hood and 65 on the hood + 10 mm, since before round Q). Verifier notes: 1.4.1 is
  locally up to about 1.9× steeper than 1.4.0 where 1.4.0 still equalled 1.3.0 (slopes, within the about 2× of
  1.3.0 above); the chord under-measures the wall arc by up to about 12 %; the face fallback also jumps (0.77 mm)
  where the wall comes within 1 mm of the opening's plane but the walk at R − margin does not reach it (docs/character-detail/VISUAL_VALIDATION.md, round Q2).
- Hair dynamics round R (validation only): dynamics 1.7.0. Long hair in the body-aware hood (from the head surface,
  resting on the body), head pitched −20°, did not come to rest with 1.6.0 (pre-roll 600 frames, 0.52 mm a frame;
  1.4.0 converged). Cause: at a step of the hood's lower wall (the straight-down extension below each 5° azimuth
  column, collision `hoodContainerFromSurface`) the friction budget was measured along the wall normal at the solved
  position, about half of the projection's push (1.52 of 2.64 mm), so the point slid and was pulled back in a 4-frame
  stick/slip cycle. Now the depth is the length of the push (`frictionDepth: 'push'`, default; 'normal' in
  `HAIR_DYNAMICS_1_3_BEHAVIOUR` / `HAIR_DYNAMICS_1_2_BEHAVIOUR`, which stay bit-identical, and `frictionDepth:
  'normal'` reproduces 1.6.0 bit for bit): the case settles in 86–91 frames. Round R static matrix (7 styles ×
  {none, helmet, hood} × 4 tilts, 100 guides, body-aware hood): 3 → 2 of 84 cases moving (the braid in the hood rolled
  30° or pitched −20°, unchanged). Hood jolt (60° in one frame, cranium hood): 400 guides 63.4 % for 30 frames → 11.4 %
  on two; 100 guides 6.4 % → 13.4 % on one frame. CLI head-turn unchanged. The pre-roll's follow-the-leader share is
  capped at 1 (1.6.0: 1.12 for long hair at `ftlVelocity` 1; the pre-roll damping is lowered instead,
  `settle().ftlShare`, `settle().damping`). The module comment's settled-start claim now states what the tests hold
  (0.01 mm a frame, the cranium hood). New test: a static start in the body-aware hood with the shoulders carried
  (fails on 1.6.0). Not fixed: on a still head in the e2e-01 hood (CLI, 400 guides) the hair still never comes to rest
  (long 0.68 → 0.27 mm a frame, afro 3.66 → 3.55 mm; stick/slip at the stepped hood wall, a collision cause);
  after the hood goes up some frames move a little more (long children f25–f29 at most 3.15 instead of 3.09 mm, afro
  guides f30–f39 1.63 instead of 1.51 mm) and others less (docs/character-detail/VISUAL_VALIDATION.md, round R;
  docs/KNOWN_LIMITATIONS.md).
- Hair dynamics round R2 (validation only, folded into dynamics 1.7.0): long hair grown against the neck, in the
  body-aware hood with the shoulders carried and the head rolled ±30°, did not come to rest since 1.5.0's
  `bendingInBody: 'skip'` (test fixture, 100 guides: shoulder radius 0.055 rolled +30° a 6-frame cycle at up to
  14.7 mm a frame; radius 0.075 rolled +30° settled with 1.6.0 but moved 4.9 mm a frame with round R, rolled −30°
  12.0 mm with both). Cause, traced substep by substep: a point whose rest pull is skipped still got gravity relative
  to the rest, which assumes that pull holds the groom up, so it had no gravity on a level head and a push partly
  upward on a rolled one; one point drifted into the lower data edge of the radial head surface (radius 0 → 102 mm
  across one cell), was thrown 14 mm out and the Verlet step kept it as velocity. Now such a point gets the whole of
  gravity (`gravityInBody: 'full'`, default) where its rest target is inside the body in the frame's own pose too
  (a first draft that also did so where only a substep's interpolated capsules held it raised the 60° cranium-hood
  jolt from 13.4 % to 55.9 % at 100 guides and from 11.4 % to 52.4 % at 400). 'relative' is kept in
  `HAIR_DYNAMICS_1_3_BEHAVIOUR` / `HAIR_DYNAMICS_1_2_BEHAVIOUR` (36 of 36 scenario digests unchanged against the
  session branch), and `frictionDepth: 'normal'` with `gravityInBody: 'relative'` reproduces 1.6.0 bit for bit.
  Measured 1.6.0 / round R / round R2: round R's static matrix (189 cases) 6 / 3 / 3 not at rest; the test-fixture
  variant search (222 cases) 54 / 31 / 26 not at rest, worst 14.7 / 14.7 mm / 69 µm a frame (the 26 are all a braid);
  the plain hood over still shoulders (42 cases) 8 / 5 / 4, long hair pitched −20° now at rest but a braid pitched
  −20° 0.39 mm a frame (round R 0.13) and a ponytail pitched −20° 0.90 mm a frame (round R 6 µm after a 0.99 mm step
  into frame 0) worse than round R; CLI head-turn (e2e-01 long, 400 guides) f36–f49 143.9 → 100.7 mm a frame, f49
  24.5 → 7.4 mm; hood jolt (100 and 400 guides) and the CLI hood-up sequence and still hood as round R (on the
  same collision version). Regression of the opt-in `ftlVelocity` 0.8 (default 0): with `gravityInBody: 'full'` it
  no longer settles the CLI head-turn (f36–f49 145.7 mm, f49 6.9 mm a frame; with 'relative' 58.1 / 1.9 mm as
  before), and the test fixture's neck turn moves 72.4 / 1.7 mm instead of 18.1 / 0.6 mm (at rest by frame 89); the
  neck-turn test now checks 0.8 with 'relative' as before and bounds it with 'full'. New tests: long
  hair rolled ±30° in the body-aware hood (fails on the session branch and on round R), the jolt unchanged by the rule,
  the parameter; a braid pitched −20° bounded at 0.1 mm a frame. Not fixed (complete list in
  docs/KNOWN_LIMITATIONS.md, Hood): the braid in the body-aware hood (100 guides: rolled 30°, pitched −20° and −30°,
  30–69 µm a frame; 400 guides: also level, pitched −10° and rolled −30°, up to about 1 mm a frame), the braid and
  ponytail in the plain hood over still shoulders, the CLI's e2e-01 hood on a still head, the CLI head-turn with the
  defaults (f49 7.4 mm a frame), and the `ftlVelocity` 0.8 regression above.
- Hair round S, the hood's wall below the head (validation only): collision 1.5.0. `hoodContainerFromSurface` dropped
  each azimuth column straight down from its own lowest head row (e2e-01: −45° at the back, −60° at the sides), so the
  wall below the head was a staircase: up to 7.45 mm between columns 5° apart (2.63 mm per degree), the normal turning
  up to 71.5° inside one grid cell; long hair resting on a step cycled stick/slip with hair dynamics 1.6.0. Now every
  column falls from one drape row (the lowest row the head reaches at every azimuth, −45° on the e2e heads) and keeps
  the largest horizontal distance of the head rows above and below it: never inside 1.4.1's wall, never below the head
  plus the clearance. The raises for `over` and `points` taper over the grid points around them (`raiseSmoothly`)
  instead of lifting single grid points. e2e-01 CLI hood: 0.75 mm per degree of azimuth, largest turn inside a cell
  below −40° 16.7° (whole hood 21.6°, beside the ear); radial clearance at the 2 014 skin points 30.0 mm (28.8 mm
  without `points`), 0 outside; nearest wall 26.6 mm (21.5); collar on the shoulders and neck at −100.3 mm (−101.7); the
  sides 20–22 mm wider 60–100 mm below the head joint. Smoothed column distances and a Laplace fill were tried and
  dropped (64° and 61.5°). Every other container and every projection onto a given container are bit-identical to 1.4.1;
  hair dynamics output without a hood, in a helmet or in the ellipsoid hood is bit-identical; the content key changes
  with the version. Open exits keep 0 outside (24 000 seeded points; sweeps 1.467 mm per 0.1 mm step against 1.405,
  widened 1.588 / 1.324 against 1.834 / 1.798). Still hood, fixture (100 guides, 7 styles × 9 head poses, body-aware
  hood, shoulders carried) with dynamics 1.6.0: 6 → 3 cases not at rest (every long case now at rest; the three braid
  cases unchanged, up to 69.3 µm a frame); with round R's dynamics 1.7.0 both collision versions bring the same 60 of 63
  to rest. e2e-01 still hood (400 guides): long 0.682 → 0.022 mm a frame at most (still about 6–11 µm a frame, pre-roll
  not converged), afro unchanged (3.66 mm at f24, the same point). Hood up on e2e-01 (dynamics 1.6.0): long guides at
  most 4.07 mm a frame (14.38), children 11.25 mm (22.81), child points over 5 mm at most 119 (1 847), points outside
  the hood f10 23 412 (51 793) and 0 from f22 (f23); f10 children 2.77 mm (0.52, worse); afro about the same (guides
  after the transition up to 1.1 mm more in some frames). With dynamics 1.7.0 the 1.5.0 hood-up runs match the 1.6.0
  ones to 0.12 mm (long guides; children identical) and 0.33 mm (afro). Tests: wall continuity and raise taper
  (`character-detail-hair-surfaces`) and a long-hair static start in the body-aware hood
  (`character-detail-hair-hood-rest`), all failing on 1.4.1; two dynamics tests take the wider hood (documented 1.4.1
  values) (docs/character-detail/VISUAL_VALIDATION.md, round S).
- Hair dynamics round T (validation only; the version stays 1.7.0): the 1.7.0 defaults on collision 1.5.0, chosen by
  a rule fixed before measuring among {push, full} (round R2), {push, relative} (round R), {normal, relative} (1.6.0
  with the share cap) and {normal, full}: (1) a candidate must bring every non-braid static case measured to rest
  (below 0.01 mm a frame from frame 1: the 189-case matrix, the 42-case hood without `body` over still shoulders, 324
  test-fixture variants, the CLI's e2e-01 still hood with long hair at most 0.025 mm a frame and not worse than
  {push, full}; the afro there excluded), (2) then the fewest of 58 dynamic metrics worse than 9c524f5 (dynamics 1.6.0
  on collision 1.4.1) by more than 10 % and 0.5, (3) ties go C, B, D, A. Only {normal, full} is eligible: {push,
  full} leaves a ponytail pitched −20° in the hood without `body` moving 0.90 mm a frame, {normal, relative} that
  ponytail 0.99 mm and at −30° 5.78 mm and long hair tilted 25° about (1, −1, 0)/√2 over 0.085 m shoulders 21.2 mm,
  {push, relative} long hair pitched −20° there 0.26 mm and two body-aware-hood variants 4.07 / 28.0 mm. So
  `frictionDepth` defaults to 'normal' again ('push' opt-in) and `gravityInBody` stays 'full'; both presets are
  unchanged (16 of 16 frame-digest sets each against 7ebce4a; the defaults equal 7ebce4a's explicit 'normal' in 16 of
  16), and the content key covers both parameters. With them: 42 of 555 fixture cases not at rest, all braid; the
  189-case matrix's worst case at rest 2.99 µm a frame; the CLI still hood long 0.0218 mm a frame (round R2's defaults
  0.0222). Worse than 9c524f5 by the rule's measure: 21 of 58 metrics (round R2's defaults 22), all from 'full' or
  collision 1.5.0, among them the late swing after 40° pitch or roll on the neck (pitch +40° f36–f49 65.3 against 16.8
  mm a frame), the opt-in `ftlVelocity` 0.8 regression (unchanged from round R2) and the 60° jolt in the surface hood at
  100 guides (2.66 % against 0.32 %); the cranium-hood jolt is 1.6.0's again (63.4 % for 30 frames at 400 guides; 'push'
  11.4 %). CLI head-turn f49 7.4 mm a frame (as round R2); CLI hood-up equals the 1.6.0 behaviour on 1.5.0. Tests: the
  static starts (long pitched −20°, rolled ±30°) run with the default and with 'push'; with the defaults 4 of the 63
  tests in the two files fail on collision 1.4.1 (hood-rest and body-aware static start, 0.52 mm a frame; the collar
  exit; the content key), the rolled ±30° tests pass there; a new ponytail test (pitched −30° in the
  hood without `body`: 'full' 0.6 µm, 'relative' 5.06 mm a frame); a collarExit test on the 1.5.0 hood (long hair below
  the collar while the hood goes up: 2.39 against 9.61 mm with the exit off); the neck-turn test is renamed (with
  'full' it is bounded, not settled). Corrections to the bullets above: round R's and R2's jolt, still-hood and hood-up
  figures are collision 1.4.1 (surface-hood jolt on 1.5.0 with round R2's defaults 2.18 % / 0.15 %); round R2's rolled
  ±30° test fails on 1.4.1 only (on 1.5.0 the 1.6.0 behaviour rests there too); round S's 'all failing on 1.4.1' holds
  with dynamics 1.6.0 (with round R's 'push' the hood-rest test passes on 1.4.1); round S's "children identical" holds
  for the child maxima (the count of child points over 2 mm differs at f19, 861 and 893); round S's "dynamics 1.7.0"
  runs were round R's dcf1546 ({push, relative}); collision 1.5.0 also lowers e2e-02's collar from −103.14 to −110.71
  mm, and adds a steep spot on the e2e-01 hood's face-opening path (azimuth 48.1°, about 14.9 mm above the collar,
  ratio 23.3 against 1.4.1's worst 16.4 on that hood; a slope of 1.165 mm per 0.05 mm step, not a jump, 0 outside).
  Drawn as the hood, the 1.5.0 container shows far fewer dark clipping patches but reads as a vertical drum with a hard
  crease at the −45° drape row, standing about 2 cm off the jaw: a look decision, the hood is a collision container,
  not a garment (docs/character-detail/VISUAL_VALIDATION.md, round T; docs/KNOWN_LIMITATIONS.md). Round T's own
  verifier confirmed the pick and every deciding number and found three doc slips, fixed afterwards (a stale 6–11 µm
  still-hood creep, now 6–14 µm; mixed f40–49 / f36–49 windows for the pitch −40° figures; two observations credited
  to a round T render that does not exist). The 7ebce4a verifier's before/after hood sheets are committed as
  `hair-roundS-hood-sequence.jpg` (70 KB) and `hair-roundS-hood-views.jpg` (61 KB) in docs/character-detail.
- Hair look, round M (validation renders only): the curled-hair envelope is capped at its free edge above the ear top
  only (`envelopeCapRegion`; representations 1.5.0), so the afro L3 comes down the sides where L0 hangs over the ears
  (afro IoU against L0 at 480 px 0.716 / 0.798 / 0.705 → 0.732 / 0.816 / 0.732 front / profile / three-quarter;
  profile ΔE 5.44 → 3.79); card widths are smoothed along the card (`smoothCardWidths`) and cards are smooth-shaded
  (`detail_views.py` 1.7.0); gathered braid and ponytail strands round the ear from above (`routeOverEar`, groom 1.4.0:
  the braid's orange nape glow and its cards over the ear are gone in the renders); `HAIR_RENDER_CALIBRATION` 1.2.0
  (mesh gains of L2 / hybrid of bob, braid, buzz, short and buzz L3). Not fixed: the afro L3 still reads as a dome
  with a hard forehead edge, its new sides end in a crumpled lower edge, the cards still read as shingles, ponytail's
  cards stay grey-blue (a hair-hued candidate measured ΔE 6.7), front ΔE 9.7 (docs/character-detail/VISUAL_VALIDATION.md,
  Hair, round M).
- Found and recorded; production defaults not changed (owner decisions or other stages): the `brown` eye texture
  is red, oversized eyeballs and lid clearance, teeth/tongue interpenetration (the opt-in `face-eye-oral@1.1.0`
  profile corrects these on request; without it nothing changes), the opaque `glass-visor` preset, visor light
  transport in Cycles (docs/character-detail/CARRYOVER.md).
- Final review at cbfff51 (documentation, comments and one stricter test only; no code, default, version, content
  key, fingerprint or fixture changed). Found, not recorded before: the hair dynamics test's one-frame jolt of 60° and
  10 cm with no item (long hair, 100 guides) gives a 2.832 % segment length error with the defaults, not the 0.11 % of
  1.3.0/1.4.0; the test bound has been 3 % since 1.3.0, so the test kept passing from 1.5.0 on. The cause is the 1.5.0
  default `bendingInBody: 'skip'` ('pull' or `HAIR_DYNAMICS_1_3_BEHAVIOUR`: 0.109 %); neither the bound nor the
  default was changed (docs/KNOWN_LIMITATIONS.md, ADR-032 final-review amendment). Corrected: status and version
  headers name cbfff51 and the current module versions (docs/character-detail/README.md, CARRYOVER.md,
  PERFORMANCE.md, whose hair timings are 5db5f42's and were not re-measured); the four eight-frame hood-up sequences on three sheets
  (rounds G, M, S) are named where the docs said no animated hair render was made, and animated stability stays
  visually unaccepted; the settled start at 400 guides is test-backed only for the afro in the hood at three tilts;
  the round M afro-children claim is open (cause untraced); the head and face ranges are re-counted on all three e2e
  exports; `skin-contact` 4.1.0 was committed in round F; the continuity wording of the default deformation stack
  follows docs/deformation/TEMPORAL.md §9.1 (continuous at the probed resolution with a gain up to about 35×,
  `tension-relax` 2.0.0's µm jump, H1 FAIL); the character-detail rollback lists the dependents (including the Blender face-corrections test, added after the review's verifier noted it); the run-mode comment
  of `src/engines/character-detail/modes.ts`; docs/engines/motion.md gains a changelog; the CI-skipped tests are
  listed (docs/character-detail/README.md); the fixture READMEs carry an exporter 1.3.0 waiver; the
  character-animation skill describes the opt-in `corrections` and the `large-diameter` grasp; rounds R, R2 and T and
  the H1 session measurements are stated to rest on uncommitted session scripts. `tests/character-detail-boundary.test.ts`
  now also checks the reverse direction (nothing under `src/engines/render` or `src/engines/cycles` reaches the
  engine through relative imports) and parses side-effect imports.
- Review fixes of PR #1 (six findings of an automated review at fc37a47; validation engines only, no production
  render, default or production fingerprint changes; the groom and hair dynamics content keys change). Physics:
  `loadRapier()` no longer caches a rejected load (a later call retries); a `trimesh` index must be nonnegative and
  below `vertices.length` (it reached Rapier as an unsigned 32-bit number). Character: `appearanceRequest` copies
  `SOCKETS` per request (request hashes unchanged); the glTF reader refuses a malformed percent-escaped URI with its own
  finding instead of throwing. Character detail: collision 1.5.1 — `radialRadius` is continuous at the edge of a radial
  solid's data inside the grid (unchanged where 1.5.0 had a surface, fading to 0 over the rest of the edge cell where
  1.5.0 jumped to 0; the jump below the grid's lowest row stays; a container's own wall keeps the 1.5.0 edge), and
  `radialSurfaceFromMesh` culls triangles exactly (1.5.0 skipped hit triangles whose centroid was over 36.9° off the
  ray); groom 1.4.1 (every read of the head surface as a position on the head keeps the 1.5.0 edge, so on the e2e-01
  scalp fixtures with the neck and shoulder colliders every style is bit-identical to 1.4.0; with the e2e-01 torso as
  a collider long hair moves by up to 26.9 mm and no longer leaves points inside the torso's faded edge) and torso
  1.1.1 (cast with the exact cull) carry the change into their keys and files. The braid test now measures the height
  above the head where the head surface has data (`'cut'`), as it did on 1.5.0, where the faded radius beyond the data
  would count as head; its bound (8 mm) is unchanged and the braid is bit-identical. Regression tests:
  `tests/physics-rapier-load.test.ts`, `tests/character-detail-hair-collision-edges.test.ts`, and new cases in
  `tests/physics.test.ts`, `tests/appearance.test.ts`, `tests/gltf-import.test.ts`.
- Second round of review fixes of PR #1 (four findings of an automated review at 431be15; two others did not reproduce:
  `containerRadius` and `tris_of` are defined, as a hoisted function and at module level). No production render,
  default or engine version changes. Garment QC (G03) takes the deepest contact with a fold instead of spreading the
  diagnostics into `Math.max`, which threw `RangeError` for a large solve (from about 125,000 entries on Node 22 here;
  the limit depends on the stack). The exchange check's `nearestMap`
  stops widening its search only when the best candidate lies within the searched cube's radius (it stopped at the
  first ring holding any candidate and could miss a nearer one in the next); where the first candidate is within 1 cm
  it returns what it returned before, so the recorded geometry figures (≤ 0.009 mm) stand. `vertexRotations` gives the
  identity to a vertex whose weights sum to at most 1e-4, which `skinDualQuaternion` leaves at its bind position (it
  rotated that vertex's corrective offsets by the normalised tiny weights; no generated body in the 16 local rig
  exports has such a vertex, the smallest weight sum is 0.954). The appearance runner reuses a dressed result only when the asset
  files it was built from are unchanged: `assets.key` beside `appearance.json` holds a key of the sha256 of every file
  the validation hashed (worn items, their meshes, materials and textures, the skin), of the five head proxies the
  script always builds (eyes, eyebrows, eyelashes, teeth, tongue: fitting, mesh and texture;
  `APPEARANCE_HEAD_PROXIES`, checked against `body_gen.py` `PROXIES` by a test), of the eye texture the spec names
  (brown, the default, is the eyes proxy's texture) and of the files the script rebuilds the body from (`base.obj`,
  the targets the body request weights by at least 1e-6, `default.mhskel`, `default_weights.mhw`: the body geometry
  hash in the request does not cover helper vertices, UVs, bone roll or weights). The request hash names paths only,
  so a file replaced at the same path was reused. A result written before this change has no key and is built once
  more; the reuse-or-rebuild step (`reuseOrBuildAppearance`) writes the key only after a successful build. Runs that
  share a directory run one at a time, so a result is never kept with another run's key: in one process in order
  (`oneRunPerDir`, symbolic links resolved), across processes through a lock file in the directory
  (`src/pipeline/dir-lock.ts`, `.run.lock`: created whole with link(2), or exclusively where there are no hard links).
  A lock is taken over only when its holder has certainly ended (same host and PID namespace, and its pid gone, or
  ended but never reaped by its parent (a zombie with no thread left, told on Linux from /proc), or reused, told by
  the process start time); one breaker at a time per stale lock, under a `.run.lock.break-<token>` marker, removes it
  only if it still carries that token, so a waiter with an out-of-date view never removes a live lock. A lock or
  marker that an exclusive creation left unwritten (no hard links: it reads, but is still not JSON 30 s after its last
  change) is taken over the same way. Any other holder (another host, by host name; another thread of
  the process, also one terminated while it held the lock, until the process ends; a lock that cannot be read) is
  waited for, at most two hours. The run validates and hashes the asset files once it holds the directory,
  and its `wallMs` leaves out the wait. Regression tests: `tests/appearance-cache.test.ts` (with a stand-in Blender),
  `tests/dir-lock.test.ts` (two processes in turn, two worker threads in turn, and four processes taking over one stale
  lock at the same moment in 30 directories) and new cases in `tests/physics-garment.test.ts`,
  `tests/exchange.test.ts`, `tests/deformation-engine.test.ts`.
- Duplicate code from a third automated review (repository scan at 44e164c): helpers with identical copies now have
  one implementation and the old names stay as re-exports, so no caller, output, default or engine version changes.
  The mulberry32 PRNG is `core/math.ts` `prng` (also `mulberry32` in hair/groom.ts, `rng` in character/system,
  `seededRandom` in deformation); the [w, x, y, z] quaternion product is `core/math.ts` `qMul` (the motion engine's
  `qMul`, the deformation experiments' `mulQ`); `stableJson` is `core/generation/artifact.ts`'s (re-exported by
  `character/identity.ts`); contact 4 uses contact 2's `faceNormals`; the secondary-motion engine uses hair
  collision's `frameToWorld`; shot QC uses `temporal.ts` `lumaPlane`; the visual-quality run uses the visual
  benchmark's `shotStats` with its own 32×48 thumbnail (the copies differed only in that constant, the benchmark keeps
  40×60); the visual benchmark and the storyboard frames take the posed-mesh `bounds` from `staging.py`, which both
  already import (checked in Blender 5.0.1: the same bounds as the old copies, and the benchmark runs). The unused
  `_down` helper in `body_gen.py` is removed; the `body_gen.py:<line>` references in `docs/deformation/` follow it.
  Not merged: `dominant_labels` in `head_export.py` and `appearance_gen.py` (the same 10 lines; `head_export.py`
  imports no module of the repository and `appearance_gen.py` only `body_gen.py` and the Cycles engine's
  `identity_asset.py`, so sharing it means `head_export.py` loading the whole body generator or a new module both
  import: proposed, left to the owner), and the `cosOf` closures of contact 2 and 4 (they read their function's
  locals). `src/core` changes, so the browser runtime is rebuilt once (the bundle is byte-identical). Regression test:
  `tests/shared-helpers.test.ts` (the outputs the copies gave, and no copy defined again under `src/`).
- Duplicate code from a fourth automated review (repository scan at 634b09b): the `cosOf` closures of contact 2 and
  4, left in the entry above because they read their function's locals, and the loop above each that turns the bind
  face normals by the mean skinning rotation, are now contact 2's exported `faceCos` and `expectedFaceNormals`, which
  take the triangles and the expected normals as arguments; each `cosOf` delegates to `faceCos`. The same
  floating-point operations in the same order, so no output, default, corrective version or fingerprint changes: the
  pinned output hashes of skin-contact 2.0.0, 2.1.0, 4.0.0 and 4.1.0 pass unchanged. Contact 3's fold cosine (the
  same arithmetic on `V3` arrays, no pinned output hash) is left. Regression test: `tests/shared-helpers.test.ts` (no
  copy defined again).
- `dominant_labels`, left above, now has one implementation: the new module
  `src/engines/character/generation/blender/vertex_labels.py`, which imports nothing. `appearance_gen.py` (the mouth
  pocket) imports it from its own folder; `head_export.py` puts that folder on `sys.path` and imports it
  (character-detail depends on the character engine; it does not load the body generator or any Cycles module). No
  output, version, request hash, cache key or fingerprint changes (`head_export.py` stays 1.3.0, the appearance stage
  0.5.0; no fingerprint hashes either script). Checked in Blender 5.0.1: head exports of 53 dressed characters equal
  the old script's apart from `seconds`, and the labels of 483 meshes in 80 `.blend` files equal the old copy's.
  Regression tests: `tests/shared-helpers.test.ts` (defined once), `tests/character-detail-boundary.test.ts` (the
  engine's Blender scripts import no other engine's module but `vertex_labels`), and `dominant_labels_is_shared` in
  `tests/blender/face_corrections.py`, which now imports `head_export` before the character engine's folder is on
  `sys.path`.
- The directory lock on a file system without hard links: a run that creates the lock (or a break marker)
  exclusively and then fails to write it (a full disk) now removes the file again, if it is still the one it
  created, so the next run starts at once instead of waiting 30 s for the unwritten file to be taken over. A creator
  that ends between creating and writing it still leaves it, and it is taken over as before. Regression test: new case
  in `tests/dir-lock.test.ts`; the case of a breaker that ended in between now ends it right after the exclusive
  creation.
- The directory lock (PR review): a lock or marker this run created and wrote is no longer reported as failed while it
  stays held by this live process. The exclusively created file is now synced after it is written, so a write the
  file system only reports late fails like the write itself, while the open file still pins it (removed if it is still
  the one created, closed once, the write's error kept). A close that fails after that leaves the lock standing and
  reported created. Failing to remove the copy the lock was linked from no longer turns a created lock into an error
  (the copy is swept once this process has ended). Regression tests: two new cases in `tests/dir-lock.test.ts`.
  Where the file system cannot sync the file (fsync reports EINVAL, EROFS, ENOTSUP, EOPNOTSUPP or ENOSYS), the lock
  is created as it was before syncing was added; its close is then where a late write shows, and a close that fails
  fails like the write and removes the file there if it still holds this run's token, which only this run writes, so
  a copy cut short counts too (the closed descriptor no longer pins the inode, whose number may be given to another
  file, so the inode cannot tell); a file it cannot read is left and waited for, like any unreadable lock. Regression
  test: the same case in `tests/dir-lock.test.ts` (fsync rejected: held and released; fsync rejected and close
  failing: fails, nothing left, also when fstat fails or the file was cut short; another run's lock, written or not
  yet written, put in its place under the same inode number: left), which now also counts a second close of a closed
  lock descriptor.
- `tests/character-detail-boundary.test.ts`: the Blender-script guard is now an allowlist. Every module the
  character-detail Blender scripts import must be one they use today (json, math, os, re, sys, time, traceback, bpy,
  mathutils, numpy) or the character engine's `vertex_labels.py`, their one repository import, which itself imports
  nothing; so a module that can load another by name or path (importlib, runpy, pkgutil, pydoc, addon_utils) and any
  package path into an engine folder (`from cycles.blender import mh`) are refused, as is a relative import. Loading
  with no import statement is refused outright: `__import__`, `__builtins__`, `exec`, `eval`, `compile` (not a method
  such as `re.compile`), Blender's loaders (`execfile`, `as_module`, `python_file_run`, `modules_from_path`,
  `load_scripts`), `exec_module`, `find_spec` and the import tables in `sys`; so is a source the scan could misread
  (a coding other than UTF-8, a non-ASCII identifier). It reads code as Python does: a byte-order mark dropped, line
  ends made `\n` (Python also ends a line at `\r\n` or a lone `\r`), comments and strings blanked but an f-string's
  replacement fields, continued lines joined, an import after a `;` or a block header's `:` and one separated by a
  form feed seen; prose in comments and docstrings is not read as a load. Checked on one sample per rule (each fails
  alone) and on the real scripts; a static guard over plain Python, not a sandbox.
- `dominant_labels` (PR review): a vertex-group membership of weight 0 no longer labels a vertex (a vertex whose every
  membership has weight 0 gets '', as one in no group), so neither the head export's skin subset nor the mouth
  pocket's lip test counts a group that moves nothing; both copies it replaced labelled it. No output changes: the
  body generator writes no membership of weight 0, and the face correction profile writes one only where it raises
  the jaw or head weight of the same vertex above 0. Checked in Blender 5.0.1: the labels of 2530 meshes (7,114,287
  vertices) in 276 `.blend` files equal the old helper's. `head_export.py`'s docstring now says that importing it
  puts the character engine's folder on `sys.path`. Regression test: `dominant_labels_is_shared` in
  `tests/blender/face_corrections.py`.

## 0.15.0 — Stage III Part IV: motion and continuous correctives (unreleased)

Validation only: the new motion engine and the deformation engine both default to `disabled`; no production stage,
approved project or ARCHIVE 001–003 uses them (`PRODUCTION_STAGES_USE_MOTION` and
`PRODUCTION_STAGES_USE_DEFORMATION` are false). Production skinning is unchanged (LBS in Three.js; DQS not enabled
globally); no production-wide corrective. The character engine, its C10 rule and thresholds, the historical records
and the generator's C10 verdict, the physics engine and `docs/physics/benchmarks/garment-regressions.json` are
unchanged. Part III is not accepted. No new dependency.

- New engine `motion` 0.1.0 (contract 1.0.0), `src/engines/motion/`: skeleton identity and joint-mapping checks,
  anatomical joint frames and limits, blending and layers, retargeting, root motion, locomotion with planted feet,
  two-bone IK, centre of mass and support, a grasp lifecycle over the character engine's grasp solver, interaction
  primitives, 15 deterministic motion QC checks (most thresholds provisional), conservative recovery, the
  `fae.motion.track/1` contract and a reference scenario (walk, pick up a cup, carry, set down, return): 3 runs on the
  fixture body, 16 of 16 stages each, 0 QC findings after recovery; on the e2e-02 and e2e-03 rigs it stops at the
  grasp choice (reported as failed). CLI `npm run motion`. Documentation: docs/motion/README.md,
  docs/motion/INTERACTION.md, docs/engines/motion.md.
- Deformation engine 0.2.0 (contract 1.1.0): `tension-relax` 2.0.0 and `skin-contact` 2.0.0 without yes-or-no
  decisions are the validation default (1.0.0 stays selectable; ADR-026). Same 12 sequences: largest change per frame
  21.98 → 9.95 mm, 99th percentile 18.14 → 3.68 mm, largest correction on the three deep `bind→sit`
  contacts the same or larger (strength not reduced);
  0.80 mm worst sub-step at 1/64 of a frame (docs/deformation/TEMPORAL.md §8). Pairs inside one hand are no longer
  corrected. **Not solved for animation:** on the motion engine's reference track the correction still changes by up
  to 25.9 mm per frame (inner thighs while walking) and is rough at 1/256 of a frame; 1.0.0 gives up to 66.7 mm on
  the same frames (TEMPORAL §8.9). H1 remains a blocking failure.
- C10 with 2.0.0: mirror 379 of 384 (1.0.0: 382); Blender's authoritative measure 71 of 72 on the three e2e bodies
  (1.0.0: 72): e2e-03 `P0` fails by one finger pair, which the mirror does not see (docs/deformation/C10_DIAGNOSIS.md §5).
- Part II gate with 2.0.0: C5 90 of 91; e2e-03 `reach` now passes, e2e-02 `sit` layer 2.42 % still fails (registry
  2.07 %, 1.0.0 2.90 %); foot anchoring re-run 16 of 16 identical to Part II (docs/deformation/PART2_INTEGRATION.md).
- `joint-volume` 1.0.0 (opt-in, not default: breaks three C10 `overhead` checks), rig and body support checks (a body whose correctives
  cannot run is refused with the reason before any file is written; contract 1.1.0 adds the `body` field: measures,
  proportions outside the measured range marked NOT VERIFIED, unknown bones listed), a faster triangle broad phase (about 300 → 55 ms
  per call, identical output). ADR-027.
- Determinism: bit-identical on one machine; hashes of 2.0.0 fixtures and of the motion reference track are pinned in
  tests (`tests/deformation-temporal.test.ts`, `tests/motion-scenario.test.ts`) so CI checks them on a second machine.
- Fixes from the end-of-part review: the cup scenario's failure path now records all 16 stages (`stop-at-surface`
  was missing; records written before, among them `motion-track-part4.json`, list 15); a non-integer parent index is
  an `invalid-hierarchy` issue instead of a TypeError; `cupScenarioKey` also hashes the grasp, interaction, recovery
  and anatomy constants and the character engine version; continuity claims in the corrective sources, the
  deformation manifest and docs qualified by the H1 animation failure; corrected numbers in the docs (grasp failure
  on e2e-02: the hand 23.5–32.8 mm into the table; one gate pose with 0.5 mm on a hand; 1.0.0 against 2.0.0 frame by
  frame; foot anchoring cases; `skin-contact` 0.54–0.72 s). Tests: `tests/motion-primitives.test.ts` (foundation
  primitives) and new cases in `tests/motion-scenario.test.ts` and `tests/motion-rig.test.ts`.
- Part IV follow-up statuses are in docs/deformation/PART3_ACCEPTANCE_CHECKLIST.md ("Part IV follow-up").

## 0.14.0 — Stage III Part III: character deformation engine (unreleased)

Opt-in: the new deformation engine's run modes default to `disabled`; no production stage, approved project,
ARCHIVE 001–003 or character-generation workflow uses it, and production use is refused while
`PRODUCTION_STAGES_USE_DEFORMATION` is false (Part VI). Production skinning is unchanged (Blender generator:
preserve-volume DQS; Three.js: LBS by default; DQS not enabled globally). The character engine, its C10 measure and
thresholds, the physics engine (0.2.0) and `docs/physics/benchmarks/garment-regressions.json` are unchanged.
Internal Stage 2 is not accepted or frozen; C10 and C5 remain technical failures of the generator's own output; C7,
C11 and C15 are not accepted. No new dependency.

- New engine `deformation` 0.1.0 (contract 1.0.0), `src/engines/deformation/`: LBS, Blender's preserve-volume DQS
  (with its scale path) and a hybrid on CPU; rig exports and a Blender measure tool
  (`src/engines/deformation/blender/rig_tool.py`, read-only on characters); a TypeScript mirror of the C10 measures;
  correctives `tension-relax` 1.0.0 and `skin-contact` 1.0.0 (default stack) and `pose-space` 1.0.0 (experimental,
  Gaussian RBF); run modes; fingerprints and a result store under `output/_deformation/`; output contract
  `fae.deformation.output/1`. CLI `npm run deformation -- export | run | measure | bench | temporal | jumps | perf | psd | part2 |
  diagnose`. Documentation: docs/engines/deformation.md, docs/deformation/README.md, ADR-015 to ADR-025 (docs/deformation/adr/), the Part III
  acceptance checklist (docs/deformation/PART3_ACCEPTANCE_CHECKLIST.md).
- C10 with the engine's positions (default stack, measured by the unchanged `body_gen.deformation` in Blender
  5.0.1): e2e-01 18 → 24, e2e-02 20 → 24, e2e-03 18 → 24 of 24 checks; mirror over 16 rig exports 326 → 382 of 384,
  none that passed before fails; two remaining failures (bench-02 `walk.edgeMin`, bench-06 `reach.foldedFaces`)
  failed before and are unchanged. The generator's own C10 verdict is unchanged: no production path uses the
  engine's positions (docs/deformation/C10_DIAGNOSIS.md).
- Part II gate with the corrected body (docs/deformation/PART2_INTEGRATION.md): C5 89 of 91, the same two failures,
  none broken; G07 and G13 fail in no pose; no QC check that passed fails (equipment G10/G11 included); the
  correction is 0.00 mm on both feet in every pose, so foot anchoring was not re-run. Not resolved: e2e-03
  `reach` collar unchanged (2.25 %), e2e-02 `sit` layer worse in degree (2.07 % → 2.90 %). With `--correctives none`
  every fingerprint and state hash equals the registry (35 of 35).
- Temporal continuity (docs/deformation/TEMPORAL.md): the correction is repeatable (80 frames deformed twice,
  bit-identical, one machine) but not continuous in the pose. On 12 interpolated sequences it changes by up to
  21.98 mm per frame; the jump probe finds 22.18 mm between two poses an eighth of a frame apart (`tension-relax`
  guard rounds switching, e2e-02 `sit`) and 15.93 mm (`skin-contact` pair search, e2e-01 `P0` hands). Acceptance
  criterion H1 fails; the fix is handed to Part IV. The pose-space model alone changes by at most 3.34 mm per frame
  and passes 22 of 24 C10 checks on e2e-02.
- Performance (docs/deformation/PERFORMANCE.md): skinning 3–10 ms per pose; `skin-contact` 2.1–7.3 s per pose,
  96–99 % of the stack; 4× the vertices costs 5.5–8.7× the stack time. Single-threaded CPU reference; no real-time
  claim (ADR-025).
- Fixed before the first commit (each with a test): the pose-space model file lost its Float64Arrays in
  `JSON.stringify`, so a loaded model corrected nothing; the run fingerprint did not include the model content;
  corrective option values were not checked for kind.
- Benchmarks in `docs/deformation/benchmarks/`: `skinning.json`, `c10.json`, `c10-diagnosis.json`, `temporal.json`,
  `temporal-jumps.json`, `temporal-pose-space.json`, `pose-space.json`, `pose-space-e2e-01.json`, `performance.json`,
  `part2-gate.json`, `part2-identity.json`; contact sheet `docs/deformation/corrected-bodies.jpg`.
- Tests: `tests/deformation-engine.test.ts` (synthetic) and `tests/deformation-c10.test.ts` (real rig exports;
  skipped where none exist, as in CI). `tests/physics-garment-pipeline.test.ts` ("no production code reaches the
  garment engine") now allows a second command-line caller of `runDressed`, the deformation CLI's Part II gate, and
  requires that it makes exactly one call, in validation mode; production code is still checked as before.

## 0.13.0 — Stage III Part II: garment–body contact (unreleased)

Opt-in: the physics engine and its garment engine are disabled by default; no production stage, approved project or
ARCHIVE 001–003 uses them, and production use is refused while `PRODUCTION_STAGES_USE_GARMENT_PHYSICS` is false
(Part VI). ARCHIVE 001–003, `projects/` and the character engine are unchanged. No C1–C15 gate or threshold and no
P01–P15 threshold changed. Internal Stage 2 is not accepted or frozen; C5 and C10 remain technical failures; C7, C11 and
C15 are not accepted. Rapier 0.21.0 stays the solver; no new dependency.

- Physics engine 0.1.0 → 0.2.0 (contract 1.0.0). New `src/engines/physics/garment/`, `foot-contact.ts`,
  `foot-run.ts` and the Blender export `src/engines/physics/blender/export_dressed.py` (Blender only for exporting
  dressed characters, never at render time).
- Garment fit (fit 1.0.0): a quasi-static contact solve per pose on the posed skin surface, one height per particle,
  contacts as bounds, explicit layer order, worn parts as colliders. Rapier trimesh soft bodies and an own relaxation
  solver were tried on real exports and rejected (ADR-010). docs/physics/BODY_GARMENT_COLLISION.md,
  docs/physics/MULTI_LAYER_CLOTHING.md.
- C5 on five generated characters, seven poses (docs/physics/benchmarks/garment-regressions.json): failing C5 gate
  checks 27 as exported → 2 after the fit, measured with the unchanged internal Stage 2 definition (2 mm, 2 %). Still
  failing: e2e-03 `reach` collar 2.81 % → 2.25 % and e2e-02 `sit` inner layer through outer 6.92 % → 2.07 %. The cuff
  case (hand skin inside the cuff, report-only) is not claimed fixed.
- Equipment attachment contract (equipment 1.0.0): seating per pose with stated collision behaviour, jointed-part
  dynamics. e2e-01-field wrist device in `present`: 1 vertex 3.15 mm in the suit as exported → clear; belt radio clear
  in all seven poses. docs/physics/EQUIPMENT_ATTACHMENT.md.
- Foot anchoring (foot contact 1.0.0): time-windowed spherical ground anchors on planted feet (`JointSchema.window`),
  released by the animation's track. Pose-holding ragdolls (docs/physics/benchmarks/feet.json): P02 fails on three
  bodies and P10 on one without anchors; with anchors no P check fails. P04 measures a windowed joint inside its
  window only. docs/physics/FOOT_ANCHORING.md.
- Eight garment material presets 1.0.0 (calibrated approximations, not measured by FAE).
  docs/physics/MATERIAL_CALIBRATION.md.
- Garment QC G01–G13 and foot checks F01–F03 beside P01–P15, with the statuses pass, fail, not-measured,
  not-applicable and experimental. docs/physics/PHYSICAL_QC.md.
- Run modes disabled (default), preview, validation, production-opt-in (refused); `FAE_GARMENT_PHYSICS`.
  docs/physics/FEATURE_FLAGS.md.
- Garment fingerprints and results stored per pose under `output/_physics/garment/`, schema
  `fae.physics.garment-result/1`; reused only on a matching fingerprint, schema and versions.
  docs/physics/CACHE_AND_FINGERPRINTS.md.
- Renderer conversion layer (`toRenderer`: three, blender, cycles). No renderer consumes garment results yet (Part VI).
- Benchmarks g1–g6 (docs/physics/benchmarks/garment.json): 211–1291 ms per pose on average per case, peak RSS
  323–353 MB, second run 100 % cache hits; g6 pose sequence pop 16.11 mm (experimental, no temporal coherence).
  docs/physics/BENCHMARKS.md.
- CLI `npm run physics -- dressed | garment | garment-bench | feet`; before/after pictures with `--images`; contact
  sheet docs/physics/part2-garment-contact-sheet.jpg.
- ADR-010 to ADR-014 in docs/physics/adr/.
- Tests: `tests/physics-garment.test.ts`, `tests/physics-garment-pipeline.test.ts`,
  `tests/physics-equipment.test.ts`, `tests/physics-feet.test.ts`, `tests/physics-garment-regressions.test.ts` (three
  describes of the last are SKIPPED without the dressed exports, as in CI).

## 0.12.0 — Stage III Part I: physical foundation (unreleased)

Opt-in: no production stage calls the physics engine, no production default changed, ARCHIVE 001–003 and
`projects/` unchanged. No C1–C15 gate or threshold changed. None of the Stage III dependencies S3-1 to S3-9 is
resolved; docs/physics/STAGE2_HANDOVER_RECONCILIATION.md.

- New engine `physics` 0.1.0 (contract 1.0.0), `src/engines/physics/`, registered as not required. docs/physics/.
- Technology audit with installed candidates (Rapier, Jolt, cannon-es, PyBullet, MuJoCo, Blender cloth) on the
  same scenes; Rapier deterministic-compat 0.21.0 (Apache-2.0) adopted, pinned. docs/physics/TECHNOLOGY_AUDIT.md.
- World contract in SI units; solver adapter interface with refusal and approximation reports; Rapier adapter
  (rigid, kinematic, CCD, impulse and multibody joints, limits, acceleration- and force-based motors, cloth, FEM).
- Fixed-step time model, input fingerprints, float-exact state hashes, checkpoints and resume, a cache in
  `output/_physics/` (`FAE_PHYSICS_CACHE=off`).
- Physical materials 1.0.0, all 34 visual presets mapped. Physical QC P01–P15, separate from C1–C15.
- Benchmarks A–F: 15 of 15 scenarios pass (docs/physics/benchmarks/results.json).
- Character proxies from generated bodies (mass from volume, de Leva segments, support polygon, balance margin);
  passive ragdoll passes all QC on four e2e bodies; pose-holding ragdoll experimental (P02 fails on three bodies,
  P10 on one).
- Diagnostics (SVG plots, contact table) and the CLI `npm run physics` (`bench`, `run`, `character`).
- ADR-001 to ADR-009 in docs/physics/adr/; proposed roadmap reconciled with STAGE3_DEPENDENCIES.
- Tests: `tests/physics.test.ts`, `tests/physics-sim.test.ts`.

## 0.11.0 — internal Stage 2 Part II (global stage 3): generated bodies; internal Stage 1 accepted and decisions D1–D6 (unreleased)

ARCHIVE 001–003 unchanged: no spec, frame or delivery of an existing production changed. Every new option is off
unless a new production names it, and refused in ARCHIVE productions.

### Internal Stage 1
- Criterion J accepted (2026-12-06); internal Stage 1 is accepted. docs/ACCEPTANCE_GATE.md, docs/engine-evaluation/STAGE1_DECISIONS.md.
- D1: new-production defaults profile `new-production@1.0.0` (options A–F, each versioned, written into the spec by
  `fae new`, `--defaults=`); `src/core/production-defaults.ts`. `new-production@1.1.0` adds G (D3).
- D2: shot-QC hard failures block production readiness; anomalies never block.
- D3: bloom input clamp `glint-clamp@1.0.0` (opt-in, Three.js only; ceiling 128 from an S02 sweep). No SSAA or TAA.
- D4: per-shot in-scattering `shot.look.inscatter`, validated on S08 and S05 against Cycles.
- D5: Blender 5.0.1 installed from download.blender.org (SHA-256 verified), roles in `config/blender.json`
  (`production` 4.5.17, `generation` 5.0.1), `scripts/setup-blender.sh`; compositor works on 5.0 and 4.5.
  docs/BLENDER_ENVIRONMENT.md.
- D6: `shot.qc.intentional` declarations; hard failures are never reclassified.

### Character system (character engine 2.7.0)
- Spec schema 1.1.0 (shape, asymmetry, face and finger controls), foundation `fae-anthro@1.1.0` (barefoot), the
  description interpreter `fae-describe@1.0.0` (`character.ts describe`).
- Body generator `mh-skeletal@1.1.1` in Blender (`character.ts generate`): MakeHuman CC0 base mesh and 68 pinned CC0
  targets, an iterative skeletal solve, measurement on the built body, C1 (40 checks) and C4 (8 checks, bind pose),
  deterministic rebuild and `--repeat` check, GLB and five clay views.
- Six benchmark bodies and three control bodies with sheets in docs/character-system/benchmark/;
  docs/character-system/ (11 Part II documents).

### Follow-up, 2026-12-06 (still Part II; owner-approved items)
- Generator `mh-skeletal@1.2.0`: eyes, brows, lashes, teeth and tongue fitted to every head and checked in C4;
  shoulder skin smoothing (fixes the P0 armpit artefact); the lip resolver (ctrl-face-broad-strong passes C4); the
  young/old age blend; `body.blend` for the production builder.
- C10: deformation in six reference poses, judged against the unproportioned reference. 8 of 9 bodies fail it,
  reported in docs/character-system/DEFORMATION.md. bench-04 and bench-06 fail C4 because of the age targets; the
  gates were not changed.
- MPFB 2.0.18 behind the provider adapter (`--provider=mpfb`, `scripts/setup-mpfb.sh`, installed outside the
  repository); compared on bench-03. `mh-skeletal` stays the production provider.
- `cast[].body` (optional, no default): a production can draw a generated body (character engine 2.8.0, scene
  contract 1.5.0, Cycles engine 0.8.0). A body failing C1 or C4 is refused; refused in ARCHIVE 001–003.
  `testbeds/testbed-generated-body`.
- Production Blender role moved to 5.0.1 (docs/BLENDER_ENVIRONMENT.md); 4.5.17 stays installable.
- D3 accepted: option G (bloom input clamp) in `new-production@1.1.0`.

### Follow-up, 2026-12-07 (still Part II, by the owner's decision; the "Stage 2 Part III" brief)
All new tools are opt-in and outside production; ARCHIVE 001–003 unchanged. No acceptance threshold changed.
C11 and C15 stay open (a person's review).
- Generator `mh-skeletal@1.3.0`: proportioning weights smoothed at the neck and seat (`REST_SMOOTHING`; the skin
  weights are untouched). C4 passes on all 11 bodies; C10
  failures smaller on four bodies, still 8 of 9 fail (docs/character-system/C10_DEFORMATION_IMPROVEMENTS.md).
- Compatibility: format round trips in Blender 5.0.1 and 4.5.17 and a Three.js probe (`character.ts exchange`),
  docs/character-system/COMPATIBILITY_MATRIX.md.
- Assets: catalogue, licence policy, provenance (SHA-256 per file read), safe import (nothing executed), adapter
  architecture.
- Appearance stage (`character.ts dress`): CC0 garments in layers, shoes, hair, skins and eyes fitted to a
  generated body, checked in six poses; sockets measured on the outer surface; `dressed.blend` kept for rendering.
- Object interaction spec and grasp engine (`character.ts grasp`): static grips solved for any measured hand.
- Posture: its own spec layer (`posture.habitual`, fingerprinted outside the body) and static posture checks.
- Identity: variant classification (variant / declared / drift), variant fingerprints, history, rollback,
  dependency-aware invalidation, drift checks (`character.ts variant | history | rollback`).
- Readiness: topology, UV and skinning measurements; visual benchmark with fixed views and regression comparison
  (`character.ts benchmark`); anatomical diversity sweep.
- End-to-end: 14-step run (`character.ts e2e`) on four new test characters in `config/characters/e2e/` (not
  designs, not in ARCHIVE films) and controlled failures (`character.ts e2e-failures`).
- Fix: an explicit `FAE_BLENDER` that does not exist or is not Blender is now an error, not a silent fallback to the
  pinned Blender.
- Fix (appearance 0.2.0): shoes are placed before garments (MakeHuman `z_depth`) and cover the legs, so a trouser leg
  is fitted over a shoe's upper and checked against it in every pose. Found by the end-to-end run: shoes06 came
  through the jeans of e2e-03 and no check saw it. A shoe under a garment is fitted against with its faces turned
  away from the body (a shoe's lining faces the leg).
- Fix (appearance 0.2.1): only shoes are turned face by face. Applied to garments too, it flipped the loose parts of
  a base layer and left one outer-garment vertex inside it on bench-03 and ctrl-face-broad-strong.
- C5 and C10 in the character gate are judged from the generated body's measurements and the appearance checks when
  they are given.

### Follow-up, 2026-12-07 (still Part II, by the owner's decision; the "Stage 2 Part IV" brief)
Development and test work only. ARCHIVE 001–003 unchanged; no acceptance threshold changed; C11 and C15 stay open;
the skinning architecture (O5) is unchanged. docs/character-system/PART4_AUDIT.md classifies every capability.
- Generator `mh-skeletal@1.4.0`: the ankle is solved in the proportioning (`ankleHeight` in C1, 41 checks; the
  e2e-03 ankle was 14 mm above plan); C4 eye–skin contacts at age 74 with a small head fixed at the cause (negative
  MakeHuman weights and float32 rounding), the limit unchanged.
- Appearance 0.3.0 → 0.4.0 → 0.4.1 (0.4.1: UV layers on equipment parts; the e2e readiness step failed without them):
  - surfaces from versioned look-library presets with a Cycles and a Three.js conversion (34 presets, 15 families);
    parametric hair and fabric colour; deterministic wear (vertex colour, Cycles roughness);
  - hair–garment measurement; the presentation pose (P0) among the checked poses;
  - procedural equipment on sockets (box, cylinder) and a fitted helmet with a glass visor, checked for
    penetration in every pose; e2e step 7 judged from it;
  - the dressed GLB in Three.js with converted materials (card hair alpha-tested, cornea blended, visor
    transmission) and a measured comparison with Cycles (`character.ts compare`).
- Fix: the chest-badge and back-pack sockets were at elbow height (middle of spine03); moved to spine01 and spine02.
- Fix: short02 read as a grey, shiny cap under studio light. Two causes: Part III gave card hair an estimated
  roughness (0.45) and the default specular, which summed over stacked cards (the `hair-cards` preset, roughness 0.62
  and specular 0.25, more than halves the white patches); and the spec's hair colour was not applied, leaving the
  asset's light ash-brown. e2e-01's spec colour is now applied; e2e-02's spec sets none (owner choice).
- Grasp visualization: resolved static holds drawn in Cycles and Three.js for every registered object
  (`character.ts grasp-render`); e2e step 8 draws the run's own grips.
- Staging props for still frames (a seat under the sit pose, a desk, a wall panel), used by the visual benchmark and
  the storyboard test. The pose is never changed to meet them.
- Storyboard dev test `testbeds/testbed-character-storyboard` (`character.ts storyboard`): six vertical frames of a
  dressed e2e character in a plain set, both renderers, repeatability by pixel hash. A dev test, not a film.
- Persistent artefact index `config/characters/artifacts.json` (`character.ts artifacts`); look components as
  artefact records; a glTF reader (`character.ts gltf`); a skinning comparison for decision O5 (nothing changed).

### Follow-up, 2026-12-07 (still Part II, by the owner's decision; the "Stage 2 Part V" closure brief)
Integration and closure work. ARCHIVE 001–003 unchanged; no threshold, check or measurement pose changed; P0 stays
in QC; C11 and C15 stay open; the skinning strategy (O5) is unchanged. Owner decisions D1–D8:
docs/character-system/STAGE2_ACCEPTANCE_CHECKLIST.md.
- C5 in P0: root cause measured with a read-only diagnostic (`c5_hand_contact.py`). P0 puts the wrist under the
  shoulder, so the hand is inside the thigh (skin and cloth), on all three e2e bodies. 6° of upper-arm abduction
  clears it by measurement; not applied (decision D1). docs/character-system/C5_P0_HAND_CONTACT.md.
- Fix: the gate reported C9 "no holds requested" although the e2e runs solve grips; it now takes the grasp engine's
  grips (an implausible grip fails C9), and stays not measured for contact on the built hand mesh.
- Fix: procedural materials without a look preset (held props) drew white in Three.js; their material record
  (`fae_spec`) is now converted.
- Storyboard: `frames[].hold` (tablet carry and read, through the existing tablet grip contract, only with `stand`);
  frames F07 and F08 with measured contacts and clearance; F01–F06 unchanged to the pixel.
- O5 evaluation (`skinning_compare.py`, read-only): what dual quaternions with 4 influences would leave in Three.js.
- Closure docs: STAGE2_FINAL_ARCHITECTURE, STAGE2_CAPABILITY_MATRIX, STAGE2_QUALITY_GATE_STATUS, STAGE3_DEPENDENCIES,
  STAGE2_ACCEPTANCE_CHECKLIST (with a freeze proposal, not declared); the Part V e2e re-run in END_TO_END_VALIDATION.

### Follow-up, 2026-12-07 (still Part II): the owner's decisions D1–D8, as recommended
ARCHIVE 001–003 unchanged. No threshold or check changed; C11 and C15 stay open (D4 is the owner's review).
docs/character-system/STAGE2_ACCEPTANCE_CHECKLIST.md#decision-status.
- D1: P0 of generated characters turns each upper arm out 6° (`body_gen.reference_pose`); generator
  `mh-skeletal@1.5.0`, appearance 0.5.0. Production identity assets keep their P0. All five e2e runs rebuilt: C5
  passes on e2e-01 and e2e-01-field; the other three still fail C5 on upper-arm sleeve pokes (S3-2), which are
  larger in the new P0. Storyboard F01/F05 changed, the rest pixel-identical. C5_P0_HAND_CONTACT.md#d1-applied.
- D2: the appearance report records the pose of its sheets (`viewPose`); no substitute pose.
- D3: opt-in dual-quaternion skinning for Three.js (`runtime/dq-skinning.ts`, GPU shader patch and CPU path), off by
  default and unused by productions; the exchange probe reports it. p99 vs Cycles 1.0–1.3 mm (linear 3.9–6.5 mm).
- D5: e2e-02 keeps the asset's hair colour; none invented.
- D6: e2e-03 wears `short02` (fringe). `build`: measured against BMI and waist-to-height (`body_volume.py`,
  read-only, 13 bodies). It is already linear and height-independent in waist-to-height, so no remapping and no new
  spec version; the data is `BUILD_CALIBRATION` / `buildMeasures`. BUILD_CALIBRATION.md.
- D7, D8: `cast[].appearance` in the production spec, validated, gated by the owner's look approval
  (`config/characters/look-approvals.json`, empty; key from `character look-key`). Refused in ARCHIVE productions,
  and refused everywhere until the production renderers draw generated clothing (S3-9), never drawn as the suit.
  PRODUCTION_APPEARANCE.md.

### Follow-up, 2026-12-08 (still Part II): "Stage 2 Part V — final Stage 2 completion" brief
ARCHIVE 001–003 unchanged. No threshold, check or gate definition changed; C11 and C15 stay with the owner. See
docs/character-system/STAGE2_ACCEPTANCE_CHECKLIST.md.
- Technology audit with licences and a measured comparison against Blender Human Base Meshes (CC0): the FAE
  generator stays; HBM is a reference and component source (`hbm_compare.py`, STAGE2_TECHNOLOGY_AUDIT.md).
- Human visual-quality system: seven camera distances × six lights in Cycles with ID masks, image checks per mask
  class, dimension checks A–G from the appearance report, defects with component, fix, status and regression
  (`character.ts quality`; `system/visual-quality.ts`, `pipeline/visual-quality.ts`, `quality_views.py`).
  STAGE2_VISUAL_QUALITY_REPORT.md.
- C5 sleeve-contact diagnostic (`c5_sleeve_contact.py`, read-only): weights are not the cause; the flagged
  upper-arm skin is hidden under the hanging arm, whose own garment panel flips the nearest-surface sign. C5 is
  unchanged; a measure against the bound garment point is proposed to the owner. C5_SLEEVE_CONTACT.md.
- Belt sockets point 45° to the rear (`SOCKETS`): the field variant's belt radio, up to 21.7 mm into the suit in
  five poses before, is clear in all seven. Every appearance fingerprint moves (sockets are measured on every
  character); bodies are reused. EQUIPMENT_AND_VISOR.md.
- Storyboard frames take a light (`studio`, `side`, `lowkey`) and the detail framings `clothing` and `equipment`;
  `--e2e=<report>`. A second spec on e2e-01-field covers every shot type of the brief. Frames without a light render
  as before. STORYBOARD_TEST.md.
- Development hair colours for e2e-02 (#2a1d16) and e2e-03 (#b5afa8): the agent's choice under the brief's §24.2
  (development characters), replacing D5 for these two runs; the character specs are unchanged.
- Visual-quality fixes found while reviewing its own sheets, each with a test: the hand-contact depth is quoted only
  where it is a hand depth; the equipment framing is not measured on a character that wears none; face flags
  behind a visor name the visor preset (`by-design`); an eye flag names the eyes and the framing, not the skin
  material; the head close-up is framed on the head and jaw skin, so the
  mouth is in frame; the closed-mouth check says what it counts and files e2e-03's 14 teeth–lip contacts (the same
  in its reference head) under S3-7.
- Final runs: five e2e runs (identity equal to D1, C1/C4 pass, C5 2/5, C10 0/5), quality reports on all five, the
  final storyboard (ten frames, three lights, both renderers) and a repeat of the Part IV–V storyboard with identical
  pixels. STAGE2_E2E_VALIDATION.md, STAGE2_QUALITY_GATE_STATUS.md (§23 audit), STAGE2_ACCEPTANCE_CHECKLIST.md
  (verdict: ready with documented "Stage 3" dependencies, that is Stage III, global stage 4; not the owner's
  acceptance).

## 0.10.0 — internal Stage 2 Part I (global stage 3): universal character system foundations (unreleased)

Nothing renders differently and no production reads the new modules. ARCHIVE 001–003 unchanged.

- `src/engines/character/system/` (character engine 2.6.0): character specification schema 1.0.0, anthropometric
  foundation `fae-anthro@1.0.0` calibrated on the MakeHuman P0 measurements, plausibility ranges, building-block
  registry (layers, regions, sockets, palettes, per-backend builds), layered fingerprints with approval records and
  variants, lossless bridge from the legacy library (all 11 identity hashes unchanged), prop/grip-site/hold model
  with feasibility per hand size and contact on box/cylinder/sphere, asset licence policy, character gate C1–C15.
  CLI `src/cli/character.ts`; example `config/characters/example-senior-biotechnologist.json`;
  `tests/character-system.test.ts`. docs/character-system/.
- Internal Stage 1 review (docs/engine-evaluation/STAGE1_REVIEW.md): gap classification, the S02 glint flicker cause
  measured (unresolved, fix needs approval), temporal-metric plan, intentional-effect proposal, open decisions.

## 0.9.0 — Part 4: Part III remediation, production-ready rendering system (unreleased)

Nothing here changes ARCHIVE 001–003: they use no look, so the probe cap and falloff options never reach them, and
their Three.js payloads and frames are unchanged. The validator refuses `look.probeCap` and experimental components
(`physical@1.0.0`) in ARCHIVE productions.

### Performance
- Scene-build cache for Blender characters (`builder.py`, `FAE_BUILD_CACHE`, default `output/_cache/blender-build`):
  key over the identity record, builder sources, MakeHuman assets, costume iteration and Blender version; atomic
  writes; unreadable files are rebuilt. Data-level check (`check_build_cache.py`): cold, warm, corrupt and
  name-clash builds equal a fresh build. Pixel check (`src/cli/build-cache-bench.ts`): warm = cold exactly, and both
  are within the fresh-vs-fresh spread. Build time 44.9 → 14.8 s (S01), 87.2 → 28.8 s (S07). docs/PERFORMANCE.md.

### Image reading
- One reader for every tool (`src/lib/media/image.ts`): explicit alpha policy (reject by default, drop, over
  black), grey expanded to RGB, 16-bit and YUV inputs, size checks. lookref, parity, cycles-sampling and colorcheck
  use it; their results are byte-identical to before (tests/image-io.test.ts). docs/COLOR_MANAGEMENT.md.

### Temporal quality
- Temporal metrics (`src/engines/qc/temporal.ts`): per-frame PSNR, temporal error against a reference sequence,
  static-pixel flicker, mean drift, and a no-reference flicker index. Benchmark tool `src/cli/cycles-temporal.ts`
  and testbed `testbed-temporal-reference` (three moving shots). Optional render-profile field `animatedSeed`
  (absent = fixed seed, as before).

### Lighting contract
- Environment probe cap mode (`look.probeCap: "unoccluded"`, opt-in): the 0.6 cap applies before the Three.js
  ambient occlusion factor, so Cycles' probe light no longer grows by 1 / factor where the probe saturates (only the
  bright exterior). Three.js renders the same; the legacy mode is unchanged.
- Light falloff models, a new look component kind `falloff` (`src/core/look/falloff.ts`): `authored@1.0.0` (as
  drawn, the legacy behaviour) and `physical@1.0.0` (1/d² without range in both renderers, intensity matched to the
  authored light at the subject). Opt-in with `look.falloff`; not part of any preset.
- Scene contract 1.4.0: each exported point/spot light carries its `decay`; the Cycles report gains `falloff`
  (lights it cannot reproduce: a decay other than 2 or a range).

### Atmosphere
- Three.js in-scattering pass (`runtime/inscatter.ts`): screen-space single scattering of point, spot and
  directional lights through the shot's medium, with the Cycles volume's parameters (σ, albedo, HG anisotropy),
  spot-light shadows from their shadow maps and camera transmittance. Off unless an atmosphere profile sets
  `inscatter` (no published profile does) or the lookref experiment asks (`--inscatter=<strength>`).

### Quality profiles
- Four versioned tiers: draft, preview, the new **high** (every final effect at 810×1440; Cycles `high` profile at
  0.75 scale, 24 samples) and final. Versions and content hashes in `src/engines/render/quality-snapshots.json`;
  profiles are frozen; runs record `profile {version, hash}`; the shot key includes a tier version once it is not
  1.0.0 (existing keys unchanged). A final run refuses any profile but the published final one, and a configuration
  whose final Cycles profile is below full resolution or a lower tier. High runs need no script approval and are never
  delivered or approvable. docs/QUALITY_PROFILES.md.

### Shot QC
- Per-shot frame and sequence detectors (`src/engines/qc/shot-qc.ts`, CLI `src/cli/shot-qc.ts`): blank, corrupt,
  missing-texture and duplicated frames, the exposure verdict, exposure jumps, shimmer, popping, fireflies, grain,
  focus, colour shifts and matte silhouettes, classified as hard failure, anomaly, potential artistic issue or
  intentional effect, with an annotated sheet and a human-review list. Report only: no production verdict changes.
  Limits in `style.ts` `shotQc`. docs/SHOT_QC.md.
- Calibrated on real renders. Shimmer is measured on the spatial high-pass, so motion does not count, and popping
  ignores tiles whose neighbours step (lossless Cycles sequences: clean settings pass, raw sampling fails). The
  grade's own film grain is a measured noise floor added to the shimmer and grain limits (`gradeNoiseFloor`). In
  Three.js shots, fireflies are an artistic finding. The ARCHIVE 001 previews were read only.

### Reference library
- `testbeds/reference-library.json`: 15 versioned reference scenes covering every category of the brief, with
  configuration hashes, recorded measurements, limitations and history; a changed scene fails the tests until it is
  recorded as a new version. Cinematic reference S11 (industrial) and S12 (night exterior) added.
  docs/REFERENCE_LIBRARY.md.

### Measurements and decisions
- Cross-renderer parity rerun after all Part 4 changes, with the baselines' frames: material testbed unchanged;
  hybrid S02/S03 identical to Part 3 (no regression). Hybrid S01, measured for the first time, is outside the figure
  limit; its cause (unoccluded Three.js ambient) was isolated with `--lighting` and recorded as two known gaps.
  docs/BENCHMARKING.md, doc 09 §9.2.6.
- Temporal denoiser benchmark (3 sequences × 8 settings): the current defaults are confirmed (denoised, fixed seed);
  the animated seed is measurably worse; no profile change. docs/TEMPORAL_QUALITY.md.
- In-scattering: the pass reaches the figure but overshoots Cycles by a shot-dependent factor; it stays opt-in and
  no global preset is published. docs/ATMOSPHERE.md, decision E.
- Visual quality acceptance gate A–J with evidence and status: docs/ACCEPTANCE_GATE.md (internal Stage 1 not
  complete: human review open).

### Architecture
- docs/HYBRID_ARCHITECTURE.md: the §3.1 requirements mapped to their implementation, the gaps, and the OpenUSD
  evaluation (not adopted: no consumer).

## 0.8.0 — Part 3: rendering engine evaluation, calibration, technology selection (unreleased)

Nothing here changes ARCHIVE 001–003 (Three.js backend; their payloads and frames are unchanged).

### Delivery colour
- Opt-in delivery colour pipeline `delivery.color: "bt709@1.0.0"` (`src/core/delivery.ts`): converts the composed
  BT.601 YUV to the BT.709 matrix the file is tagged with. `legacy` (absent) is byte-identical to before; the validator
  refuses any `delivery.color` in ARCHIVE 001–003. Measured with `src/cli/colorcheck.ts` through the real encode path:
  saturated patches from up to 18.7 ΔE to ≤ 2.5 (within 1.3 of the 8-bit floor), skin from ≤ 3.7 to ≤ 0.65, greys
  unchanged. docs/COLOR_MANAGEMENT.md.

### Cache correctness
- One fingerprint module for every Cycles key (`src/engines/cycles/fingerprint.ts`): scene contract, set content,
  adapter sources, the pinned MakeHuman assets (new) and the Blender version. `lookref --reuse-cycles` used to compare
  scene contracts only, so a change of the Blender adapter or of the set could reuse a stale frame; it now uses the
  same inputs as the production key, and runs without a key are never reused. Regression tests change each
  dependency in a copy (`tests/cycles-fingerprint.test.ts`). Production Cycles keys change once (asset pins added).

### Tablet grip (Three.js)
- Explicit grips (`grip: "read" | "carry"`) are fitted to the drawn hand: the procedural hand or the identity model's
  skinned vertices. Fingers lift to first contact, the board rests on the palm (`read`), and the thumb either clears
  the board (`read`) or wraps onto its front face (`carry`). Without `grip` nothing changes. Measured with
  `src/cli/grip.ts` (new runtime query `FAE.grip`): legacy fingers enter the board by up to 6 mm; fitted grips touch
  with all fingers, with no penetration over all frames. docs/TABLET_GRIP.md.

### Benchmarks
- Reproducibility metadata for runs (`src/pipeline/bench-meta.ts`): machine, software versions, and fingerprints of
  the Three.js runtime, the Cycles adapter, the render profiles and the lockfile. Added to lookref reports and history
  lines, with the Cycles cache status per shot.
- `src/cli/cycles-sampling.ts`: Cycles sample/denoise sweep against a high-sample reference (time, build, peak RSS,
  PSNR; `src/engines/qc/noise.ts`).

### Parity verdicts
- `parity` classifies every metric as pass, known, resolved, regression or new against `config/parity-known.json`
  (value when explained, cause, document). `PARITY_LIMITS` are unchanged. The exit code is 1 only on a regression or
  an unexplained failure of the total pair; `--strict` keeps the old rule and `--verdict=<run>` reclassifies a report.
  The hybrid testbed's permanent exit 1 was three documented luminance gaps (doc 09 §9.2.6), now listed as known.

### Ambient calibration (opt-in)
- `look.ambientOcclusion`: a number in (0, 1] or `set@1.0.0`, the measured visibility of the world light per
  environment (`src/core/look/occlusion.ts`, ten reference shots). Replaces only the rig's Three.js factor; Cycles is
  unchanged by construction. Needs a rig; refused in ARCHIVE productions. `lookref --ambient-occlusion` and
  `--atmosphere` apply overrides for one run.
- Verified on all ten reference shots (lookref run `20261206-085952` against `20261206-060338`): Three.js darker by
  1.4–11 %, Cycles unchanged except S10 (+1.6 %: the environment probe is at its cap outside); the mean distance of
  the Cycles / Three.js ratio from 1 fell from 0.60 to 0.54 stops (frame), 0.65 to 0.62 (figure), 0.56 to 0.52
  (set). S08 and S10, where Three.js was already darker, move further away. docs/LIGHTING.md.

### Lighting and media diagnostics (no change to any look)
- Runtime experiments for one run (`LightingExperiment`): `decay2` and `noCutoff` (set lights with physical falloff
  and without range), `shaftScale`; lookref `--falloff`, `--shaft-scale`, multi-run `--reuse-cycles`. Inert in
  production and excluded from production cache keys.
- Set-light gap (S03/S06) isolated: the falloff, a contract gap (Three.js decay 1.3–1.8 with a range, Cycles 1/d²);
  the additive cones are 2–4 %. Decision options in docs/LIGHTING.md.
- Dense media isolated: S08 is the steam (renderers agree within 0.76–1.09 in clear air); S05 is not the smoke. A
  shaft-strength sweep matches S08's frame mean only with a visible artefact and does not reach the figure, so no new
  atmosphere version was published. docs/ATMOSPHERE.md.
- Cycles sampling study (run `20261206-091901`): OIDN at 4–8 spp is closer to the reference than 64 raw samples;
  returns above 16–32 spp are small. No profile changed. docs/BENCHMARKING.md.

### Documentation
- docs/BENCHMARKING.md (fairness rules, metadata, parity verdicts, sampling study), docs/engine-evaluation/
  (technology evaluation with evidence labels, hardware audit, selection matrix, recommendation; architecture audit).

### Foot contact
- Models 1, 2 and 3 compared on 28 cases: 12 new ones cover raised floors, diagonal and long walks, a bend, turn 90°,
  kneel/crouch at other headings and heights, and walk → kneel/turn/press. The tool also reports height and
  stability (penetration, float, bob, jitter). Model 3: slide ≤ 9.1 mm everywhere (models 1–2 up to 272 mm), walk
  jitter 0.6 mm per frame (13 mm). Still opt-in; the recommendation is in docs/FOOT_CONTACT.md.
- Fix: model 3 solved a turn after a walk from the walk's start: the foot was planted 0.68 m away and the leg kicked
  up. The new `steppingSegmentStart` finds the current stepping segment. Now 9.1 / 1.7 mm. Covered by tests.

## 0.7.0 — Part 2: cinematic rendering, visual quality, rendering system (unreleased)

Nothing here changes ARCHIVE 001–003: every new capability is opt-in through a spec field without a default, and
their scriptHash, payloads and Three.js frames are unchanged (tests; byte-identical stills).

### Look library (`src/core/look`, docs/LOOK_LIBRARY.md)
- Versioned, immutable components (`id@x.y.z`, snapshot test): 10 lighting rigs, 25 PBR material presets,
  7 atmosphere profiles, 4 camera profiles with composition presets, 7 grades, 11 look presets. Manifests carry
  dependencies, renderer support and status; experimental components are refused in ARCHIVE productions.
- Shared, display-referred post stage: the grade is one pure function (`gradeImage`) used by the Three.js shader and
  by the Cycles post stage. On real frames the two agree within 1 code value (grain off; with grain the same
  distribution). docs/COLOR_MANAGEMENT.md.
- Bloom calibrated to the Cycles Glare (grades and looks 1.1.0, bloom model `excess`): UnrealBloomPass adds about
  9 × strength × the whole pixel above the threshold, the Glare strength × the excess. This was the largest cause
  of the look-mode brightness gap. 1.0.0 versions are unchanged. docs/REFERENCE_SCENES.md.

### Lighting and colour
- Rigs with explicit illuminance, placement from the camera, shadow policy and ambient occlusion factor; per-light
  diagnostics (`lookref --lights`) attribute the renderer gap to each light group. docs/LIGHTING.md.
- Colour-management audit of both renderers and region colour metrics (characters, set, reflective, lit, shadowed;
  `src/engines/qc/color-metrics.ts`). Finding awaiting approval: the delivery MP4 is tagged BT.709 but converted with
  the BT.601 matrix (ΔE 10.4 on saturated greens); not changed because it changes every film.

### Characters
- Foot contact model 3 (opt-in `animation.contact: 3`): stance lock for walking and turning, lifted first step and
  settle step, root motion for kneel and crouch. Gated cases ≤ 9.1 mm (walk), 1.7 mm (turn, kneel, crouch).
  docs/FOOT_CONTACT.md.
- Tablet grip contract (`src/engines/character/interaction.ts`): grips `read` and `carry`, selectable per character
  (`grip`) and implemented in both renderers; without it each renderer keeps its legacy grip. docs/TABLET_GRIP.md.
  Scene contract 1.3.0 (optional `grip`).

### Tools and reference scenes
- `src/cli/lookref.ts`: ten cinematic reference scenes in both renderers, before/after, per-light diagnostics,
  `--reuse-cycles`. docs/REFERENCE_SCENES.md. Reference testbeds `testbed-cinematic-reference`, `testbed-tablet-grip`.

### Part 1 guarantees re-checked after Part 2
- Hybrid parity (`parity.ts testbed-hybrid-control preview S02:1 S03:2.2`): silhouette IoU 0.945 / 0.964 (limit
  0.85). Every layer's metrics are within 0.002 of the last Part 1 run, including the luminance ratios that were
  already outside their limits in Part 1 (S02 total 1.28, S03 total 1.45).
- `animation.contact: 2` stays opt-in; ground-height validation and the Cycles content-key resumption are unchanged.

## 0.6.0 — Part 1: technical defect closure, render validation, foundation hardening (unreleased)

### Parity and lighting
- Object-ID matte silhouettes in both renderers. The hybrid testbed's S02 renderer IoU goes from 0.812 (plate mask,
  lost dark visor pixels) to 0.945 (matte). The 0.85 limit is unchanged. The plate mask stays as a diagnosis:
  segmentation, geometry or shading. Doc 09 §9.2.5.
- All Cycles parity passes of a shot run in one Blender process. S02 needs 209 s for 6 passes, against about
  830 s as 6 processes.
- `parity --lighting`: controlled experiments that isolate the lighting causes (castShadow-only shadows, direct
  light only, no emissive bounce, a neutral view in both renderers). Diagnostic only. Doc 09 §9.2.6.
- Tablet grip: the renderers hold the tablet differently by design (Three.js flat on the palm; Cycles a pinch at
  the top edge, carried at the side). Documented, and left for a creative decision. Doc 09 §9.2.7.

### Characters
- Foot contact model 2 (opt-in, `animation.contact: 2`). Gated regression cases stay within 2.2 mm, against up to
  341 mm in model 1; a measurement tool covers 16 cases. Existing films are unchanged. docs/FOOT_CONTACT.md.

### Validation
- Ground height: the shared floor data per set catches characters inside tiers or platforms, floating, outside the
  set, or walking through a level change. Its first run flagged the composer's biotech-lab entrance, which starts
  behind the south-wall door. The door approach was missing from the floor data and has been added there; no spec
  or composer staging changed.

### Cycles backend and performance
- Frame-level resume with integrity checks (`frames.json`, SHA-256 per frame, PNG completeness, render key).
- Production cache key from the static import closure of `render_contract.py`, so parity-only edits no longer
  invalidate production renders.
- Baseline tool: first frame vs steady state, software versions, cold/warm caches, benchmark history
  (`docs/benchmarks/history.jsonl`).

## 0.5.0 — production integration: shared identities, parity, postures (unreleased)

### Characters and rendering
- Shared identity model: one Blender-built skinned GLB per cinematic identity with the shared material
  specification; Three.js can draw it (`FAE_CINEMATIC_IDENTITIES=1`); reference measurements in P0 committed as
  `src/engines/character/measurements.json` (`fae characters measure`).
- Cross-renderer parity suite (`src/cli/parity.ts`, `testbeds/testbed-material-parity`, `qc/parity.ts`).
- Seated posture `sit` in both backends with shared geometry (`posture.ts` / `acting.seated_legs`), posture-aware
  reach and seat checks in `fae validate`; `testbeds/testbed-seated-posture`.
- Fixes: GLB sheen exported without its weight (light-grey suits in Three.js); two-bone IK bent knees backwards on
  the shared model; pruning deleted an identity asset just built when sources changed during the build.
- Hands (Cycles backend): grip-first tablet hold (board placed from the posed hand, thumb on the front face, grip
  re-applied every frame), pointing with the index finger on the line to the target and the arm not locked;
  deterministic secondary motion of belt pouches. Parity shadow plates in both backends (silhouette without the
  contact shadow). Cycles engine 0.5.0.
- Parity with one authoritative pose: the Three.js shared model's bone matrices (`FAE.poses`,
  `SkinnedIdentity.snapshot`) drive every Cycles parity pass (`FAE_POSE_FILE`, `pose_source.py`, exact: 163 bones,
  0.01 mm); the animation difference is reported separately as the `pose` pair. Limits unchanged.
- Cycles acting: a press on a key low in front bends the torso until it is in reach and looks at the key (the
  arm alone stopped 71 mm short); reach-lean shoulder model calibrated by measurement in both backends
  (`TORSO_PITCH_PER_LEAN.standing` 1.2 → 0.75; validator warnings only).
- Fix: the reference pose P0 measured the palm twist in world space, so parity frames of a character turned in
  its scene mapped bone rotations up to 180° wrong (hybrid testbed: tablet at the wrong angle). Now in armature
  space; regression in `test_identity_reference_pose`. Hybrid testbed parity results in doc 09 §9.2.4.
- Visual/rendering baseline: `testbeds/testbed-reference-suite` (lab, suit, visor, metal and glass, volumetric
  corridor) and `src/cli/baseline.ts` (both backends, settings, timings, memory); recorded in
  docs/RENDER_BASELINE.md.
- Scene contract 1.1.0: shared bloom, export notes, Three.js ambient probe carried to Cycles; custom-shader meshes
  are left out of the set export and reported instead of arriving as opaque white.

### Environments and pipeline
- Set versions for all environments; lab-interior console as layout data with published surfaces (document 08
  E2/E5 on one set).
- Draft history: draft/preview runs keep their film, captions, QC report and contact sheet
  (`output/<id>/history/`).

Details and measured results: docs/character-visual/09-shared-identity-models.md.

## 0.4.0 — hybrid rendering foundation (unreleased)

### Architecture
- Scene contract 1.0.0 (`src/core/scene-contract.ts`): the renderer-neutral, resolved description of a shot (camera,
  lights, exposure and fog per frame; set GLB; characters with identity and root track; render profile; device).
  The Three.js runtime produces it (`FAE.sample`, `FAE.exportSet`; render engine 2.1.0, contract 1.1.0).
- New optional engine `cycles` 0.1.0 (`src/engines/cycles`): renders chosen shots in Blender/Cycles from the scene
  contract into the same intermediate shot files. Feature flag: `config/render.json` `backends.cycles.enabled`
  (off) or `FAE_CYCLES=1`; a shot opts in with `render.backend: "cycles"` (optional spec field, no hash change).
- Render profiles `draft` / `review` / `production` and device selection (`auto`, `cpu`, `gpu`) in
  `config/render.json`; `fae hardware` lists Blender, CPU and GPU devices.
- One character definition for both backends: optional `cinematic` block on `CharacterDef` (character engine
  2.2.0, contract 1.1.0); `identityHash()`; `fae characters export|check|list`.
- The reusable Blender character code moved from the PoC into the engine:
  - `poc/character-visual/blender/mh.py` → `src/engines/cycles/blender/mh.py`;
  - `poc/character-visual/blender/costume.py` → `src/engines/cycles/blender/costume.py`;
  - `poc/character-visual/blender/materials.py` → `src/engines/cycles/blender/materials.py`;
  - `poc/character-visual/blender/pose.py` → `src/engines/cycles/blender/pose.py`;
  - `poc/character-visual/blender/locomotion.py` → `src/engines/cycles/blender/locomotion.py`;
  - acting helpers from `poc/character-visual/blender/scenes.py` → `src/engines/cycles/blender/acting.py`;
  - `poc/character-visual/assets.manifest.json` → `src/engines/cycles/assets.manifest.json`;
  - `poc/character-visual/fetch_assets.sh` → `scripts/fetch-makehuman.sh`;
  - `poc/character-visual/characters.json` → the `cinematic` blocks in `src/engines/character/characters.ts`
    (exported to `src/engines/cycles/blender/identities.json`).

### Pipeline
- The runner chooses a backend per shot (`src/pipeline/backends.ts`): Cycles only when the shot asks for it, the flag
  is on, nothing blocks it (`cyclesBlockers`) and a Blender ≥ 4.2 is found; otherwise Three.js, with the reason in
  the log and in the shot's state record. At most one Blender render at a time. Three.js shot cache keys are
  unchanged; Cycles keys add the Blender-side source hash, the profile and the Blender minor version.
- `fae validate` warns about shots that ask for Cycles but cannot have it.
- `fae estimate <id>`: render time and disk per shot before rendering, from `config/render-benchmarks.json` and the
  project's own earlier renders; every number is marked measured or theoretical.
- Testbeds: `testbeds/<id>` holds technical test scenes in the spec format (not films); every command resolves an id
  in `projects/` first, then `testbeds/`. First testbed: `testbed-hybrid-control`.
- `fae validate` warns when a standing character's `press` / `reach` / `type` target is beyond the arm
  (`src/pipeline/staging.ts`), using rig proportions measured by the Cycles adapter (report `body`). It flags
  ARCHIVE 001 S04 and S08 (reported, not changed) and the testbed's S03 (standing at a seated-height desk).

### Fixes
- Cycles light conversion: Three.js light values are radiometric at a pixel scale of 1 (no 683 lm/W); the first
  version of the adapter divided by 683 and rendered almost black. Derivation in `docs/engines/cycles.md`.
- A background Blender is killed when the CLI exits or is interrupted.
- `fae render <id> --shot S02` (any shot but the first): the output file was looked up by the shot's position in
  the film inside the list of selected shots, came out undefined, and every attempt failed after rendering. Shot
  files are now resolved by id (`shotFile`).
- Cycles walk driven by a contract track: the drive is scaled by the path's polyline length (it was scaled by the
  distance driven, so partial walks ran up to 2.4× ahead and planted feet floated 443 mm), and steps are timed by
  the speed at their middle, so the first steps keep up with an easing-in track (stance leg had over-stretched by
  up to 129 mm). Regression test: `test_locomotion_drive_partial_walk`.
- Cycles: characters are built before the set is imported (build 270 s → 100 s for two characters); the wrist
  approach offset is in the character's frame, not world axes.

### Repository
- `tests/docs.test.ts` checks CHANGELOG.md again instead of exempting it: the old side of a move record must
  exist in git history, every other path must exist now, globs must match. CI checks out full history.

## 0.3.0 — architecture reorganization and production readiness (unreleased)

### Architecture
- Source tree reorganized into `core / lib / integrations / engines / pipeline / cli`. Moves:
  - `src/story` → `src/engines/story`;
  - `src/3d` → `src/engines/render`;
  - `src/animation` → `src/engines/character`;
  - `src/audio` → `src/engines/audio`;
  - `src/editing` → `src/engines/editing`;
  - `src/quality` → `src/engines/qc`;
  - `src/audio/models.ts` and `src/audio/asr.ts` → `src/integrations/models`;
  - `src/rendering/ffmpeg.ts` → `src/lib/media`.
- Engine manifests with an implementation version, a contract version and `dependsOn` ranges; public `index.ts`
  entry points; registry and compatibility check (`fae engines`). Each run records every engine's version.
- Four import cycles removed. `tests/architecture.test.ts` enforces boundaries, entry points and no cycles.
- Configuration separated from code: `config/series.json`, `config/engines.json` (zod-validated), `.env.example`,
  `fae config`.
- Render cache keyed by the hash of the built runtime bundle (the build is deterministic), so unrelated edits no
  longer re-render shots.

### Repository
- CI (`.github/workflows/ci.yml`): static checks, unit tests, integration/render smoke tests, and a manual draft
  film job. Approval is never automated.
- Prettier formatting; the compiler fails on unused code; Markdown link and doc-path checks.
- Dependency inventory and licence allow-list (`npm run deps:report`, `docs/DEPENDENCIES.md`).
- `overrides` pin patched `sharp` (0.35.6) and `tar` (8.1.2): `npm audit` reports 0 vulnerabilities.
- Root docs moved to `docs/`. New: `DEVELOPMENT.md`, `TESTING.md`, `CONFIGURATION.md`, `DEPENDENCIES.md` and
  `docs/engines/*.md`.
- Removed the `produce:archive-001` npm script, which approved the script by itself.

### Story
- One series narrator (`config/series.json`). The validator warns when an episode's voice differs.
- The ARCHIVE 002 draft voice changed from `af_bella` to the series voice `af_heart`. Its script is not approved
  yet.

- Story engine 2.1.0: the composer stages secondary characters inside the camera frame and checks
  over-the-shoulder offsets over the whole camera move (`tests/story-framing.test.ts` covers every world ×
  structure).
- Sound ↔ picture validator rules (`src/engines/story/sound-picture.ts`): an event sound without its source, a
  flash nobody hears, footsteps on the wrong floor, wind indoors. The three films have no contradictions.

- Project identity rules (`src/engines/story/identity.ts`): the archive number in the id and on screen must match
  (error); a title that no longer matches the id's slug is a warning until the user decides. Optional
  `workingTitle` records "keep this id"; `fae retitle <id> --title "…" [--rename]` carries a new title through
  title, concept, end card and — with `--rename` — the id, project directory, output directory and record.
- Story engine contract 1.1.0 (new exports: `identityIssues`, `parseProjectId`, `endCardText`, `soundPictureIssues`).

### Characters (engine 2.1.0)
- No frontal close-ups of uncovered stylised faces: the composer's reaction shot is now a lost profile, and the
  validator warns on frontal face close-ups (`characterStyle` in `style.ts`, `src/engines/story/faces.ts`).
  ARCHIVE 002 S06 and ARCHIVE 003 S07 were restaged this way (draft changes for the user's review).
- Hair bug fixed: the nape band wrapped across the cheeks (jagged patch at the temples). Finer hair caps, rounded
  brows. Characters with bare heads look different in every shot.

### Production workflow
- Run policy (`src/pipeline/policy.ts`): final quality needs an approved script and a production narration
  provider; draft and preview may run with an unapproved script and are labelled UNAPPROVED, which blocks
  readiness. `--narration` is an explicit, recorded override.
- Four separate film states (`fae states <id>`): technical QC, production readiness, creative review
  (`fae review <id> accept|changes`) and final approval. A film can be approved only at final quality and not
  after "changes requested". Technical PASS never implies approval.
- A draft or preview run now ends `succeeded`, with the `film-approval` stage `not-applicable`. It used to end
  `awaiting-approval`, although such a film can never be approved. Final runs still end `awaiting-approval`.
- Framing preflight stage (`fae framing <id>`): every shot is loaded without rendering and checked against each
  character's framing intent (`characters[n].framing`: required, optional, offscreen). Blocking at final quality.
- Exposure preview (`fae exposure <id>`): three draft stills per shot judged like QC, without a film render.
- Delivery package (`fae deliver <id>`): MP4, captions, QC report, contact sheet, audio report, spec and script,
  config snapshot, timing, the four states, limitations and a sha256 manifest, in
  `output/<id>/delivery/<quality>-<runId>/`. Refuses a film that differs from the recorded checksum.
- Each run records the spec hash it used, so a delivery can say whether the film shows the current spec.
- Output retention strategy and measured output sizes in `docs/ASSET_STRATEGY.md` (the earlier size figures were
  too low).

### Performance
- Draft and preview films are encoded with a fast "review" preset (`REVIEW_VIDEO_ARGS`; editing engine 1.2.0):
  measured 4× faster than the delivery encode, SSIM 0.965 vs 0.978 against the source, still bit-reproducible.
  Final quality keeps the delivery encode. Pipeline timings: `docs/PERFORMANCE.md`.

### Editing (engine 1.2.1)
- Fix: captions broke times and numbers at their colon, point or comma. The ARCHIVE 002 draft showed "At 03: 54" and
  ARCHIVE 003 split "01:51" across two cues. Found on the draft contact sheets; covered by `tests/editing.test.ts`.

### Quality control (engine 2.1.0)
- `narration-lines`: every narration line is classified ok, unclear, missing, truncated, duplicated or
  misassigned from ASR of its window of the mix.
- `caption-sync`: caption cues against narration timing (±0.12 s).
- Framing QC honours the framing intent.
- Exposure is judged against `lighting.intent` (`normal`, `low-key`, `high-key`):
  - a low-key shot passes dark only while its subject reads (subject-window contrast and highlight);
  - insert shots are checked for clipped document and screen detail;
  - thresholds are `lightingQc` in `style.ts` and documented in `docs/VISUAL_BIBLE.md`.

### Films (drafts; no script is approved)
- ARCHIVE 001 S08: the second operator was ~46° off the lens axis in a ±17.5° frame. Moved into frame, at the
  note desk. In S04 the operator is marked `offscreen` (the flashlight comes from off screen).
- ARCHIVE 002 S03, S07 and ARCHIVE 003 S03: restaged so every required character is in frame.
- ARCHIVE 002 S07 is declared `lighting.intent: "low-key"` (night alarm, rim-lit figure; the subject reads).
  This is a creative statement for the user to confirm.
- ARCHIVE 003: the id says "the third signature", the title says "Nothing Ever Happened Here". The validator
  now warns about it; the choice is the user's (`workingTitle` or `fae retitle`).
- ARCHIVE 003 S01: exposure 1.05 → 1.35 (the opening walk-in was underexposed; the figures did not read).
- The recorded script approvals of ARCHIVE 001 and 002 no longer match their specs (stale); both scripts need a
  fresh approval by the user. The ARCHIVE 002 approval had been recorded by an automated session (`by:
  claude-autonomous`); because it is stale it has no effect, and it must not be renewed by anyone but the user.

## 0.2.0 — production upgrade

- **Narration:** Kokoro-82M neural narration; recorded takes aligned with local Whisper; voice tiers in QC; ASR
  intelligibility check.
- **Characters and sets:**
  - character system v2: anatomy, hands, outfits, helmets;
  - a modular kit and six new sets.
- **Rendering:** GTAO, depth of field and reflections.
- **Story engine v2:** nine structures, five worlds, critique and scoring.
- **Audio v2:** 39 SFX, set acoustics, four music cues.
- **Pipeline and QC v2:**
  - pipeline v2: visual-only cache keys, verified cache, retries, memory-aware workers, timing;
  - QC v2: exposure, framing, scene integrity and dead air; production readiness kept separate from technical QC.

## 0.1.0 — first production engine

- Spec, validator and timeline.
- Three.js runtime in headless Chromium.
- Procedural characters, audio and captions.
- Composition, QC and a resumable pipeline.
- ARCHIVE 001 — THE LAST SIGNAL.
