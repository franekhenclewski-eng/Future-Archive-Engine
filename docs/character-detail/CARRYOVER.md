# Carryover register at the start of Stage III Part V

What Parts I–IV left open, how Part V classified each item, and what Part V did with it. Classes, as the Part V brief
defines them:

1. **blocking for Part V**: Part V results would be wrong or unsafe without it;
2. **parallel-safe**: can continue alongside Part V without affecting its results;
3. **outside Part V**: belongs to another part or stage; recorded, not worked on;
4. **needs owner approval**: the next step is a decision the brief reserves for the owner.

## Handover check (brief §0.1, §0.11)

- Branch `claude/modest-carson-vnzd41` at the start: local HEAD = `origin` = the GitHub API branch head =
  `090505c` (Part IV's last commit). Working tree clean. No repair was needed; nothing was force-pushed or rewritten.
- `npm run check` on that commit: 103 test files, 994 tests passed. CI on that commit: run 49000236041, success.
- Engines not recreated or duplicated (§0.2): deformation 0.2.0 / contract 1.1.0 and motion 0.1.0 / contract 1.0.0
  (`fae.motion.track/1`, scenario `motion.scenario.cup@1.0.0`) are used through their public entries. Part V extends
  the deformation engine additively (0.3.0 / contract 1.2.0: a corrective version and probe functions); the motion
  engine is unchanged. *Update after the Part V rounds:* deformation 0.4.0 / contract 1.3.0 in Round A and contract
  1.4.0 in Rounds F and G (the version stays 0.4.0: `configFingerprint` hashes it); motion 0.2.0 / contract 1.0.0 with
  cup scenario 1.1.0 and recovery 1.1.0 (rounds B1 and C2, row `e2e-02 / e2e-03` below).

## Register

| item | origin | state at handover | class | Part V action and result |
| --- | --- | --- | --- | --- |
| H1 corrective continuity on animation | deformation, Part III–IV | FAIL for animation | **1 → 2** | Cause measured (iterated pair search amplifies the skin's motion up to 35×; continuous, not switching). Experimental `skin-contact` 3.0.0 removes the cause (continuous, bounded gain) but passes C10 only 337 of 384, so not default. Safe boundary established and tested: Part V never consumes corrected positions (so Part V output is unaffected by any stack). The head region measures 0 mm on every track frame, but the default `skin-contact` 2.0.0 has no head rule and moves head vertices on one of 96 C10 poses (1.85 mm); the opt-in 2.1.0 pins the head ([TEMPORAL.md §10.13](../deformation/TEMPORAL.md)). Default stack still **FAIL** ([TEMPORAL.md §9](../deformation/TEMPORAL.md), [ADR-028](../deformation/adr/ADR-028-volumetric-contact-and-safe-boundary.md)) |
| H2 explained jumps | deformation, Part III–IV | PARTIAL | 2 | Worst steps of the three tracks explained by vertex, corrective and mechanism, including a 1.5–7.7 µm `tension-relax` 2.0.0 jump (divisor of the edge average); PASS for the measured worst steps |
| H3 determinism | deformation, Part III–IV | PASS (one machine; fixtures and motion track on CI) | 2 | Unchanged; 3.0.0 bit-repeatable on one machine (test). Part V's own temporal state is checkpointed and tested for order independence |
| D4 joint volume default | deformation, Part IV | implemented opt-in, not default | 4 | Not enabled (enabling joint-volume globally needs the owner) |
| E1 hip volume loss | deformation, Part IV | PARTIAL | 3 | Not worked on |
| G3 other rigs | deformation, Part IV | PASS (detection, refusal) | 3 | Not worked on for the body; Part V adds rig contracts for the face, jaw, eyes, scalp and hair |
| I5 foot anchoring | physics, Part IV | PASS | 3 | Closed; not touched |
| C5 e2e-02 `sit` layer fit 2.42 % | garment engine, Part II | FAIL (pre-existing) | 3 | Not fixed, garment engine not modified, not claimed fixed |
| C10 Blender baseline 71 of 72 | Stage 2, deformation | PARTIAL | 3 | Baseline kept; not claimed fixed. 3.0.0 measured in the mirror only (337 of 384) |
| e2e-02 / e2e-03 stop at `grasp-choice` | motion, Part IV | FAIL on 2 of 3 bodies | 3 → closed | At the first Part V commit not worked on (Part V's track measurements use only the walking frames before `grasp-choice` on those bodies and the full track on e2e-01). Rounds B1/C2: the cup scenario completes 16 of 16 stages on e2e-02 and e2e-03 (scenario 1.1.0: knee bend on e2e-02; `large-diameter` grasp 1.0.0, tilt 15°, approach arc 80 mm on e2e-03; recovery 1.1.0). e2e-02: no QC finding before or after recovery. e2e-03: 11 warnings raw, 6 after recovery (all in the walk to the table), no error. Open: the gait's foot.L creep on e2e-03 (drift warnings 17.8 and 20.1 mm, frames 13–21 and 43–48). [docs/motion/README.md](../motion/README.md) |
| running | motion, Part IV | not validated | 3 | Not validated; where a Part V test uses the run gait it is labelled "not validated" |
| grasping beyond the cup | motion, Part IV | not built | 3 | Not worked on |
| physical simulation | physics | partial (rigid, cloth adapter) | 3 | Part V's hair and secondary motion are kinematic, position-based approximations and are labelled so; no physical simulation is claimed |
| QC calibration | QC | open | 3 | Not worked on |
| renderer integration | all engines | not started | 4 (Part VI) | Not done; the `character-detail` engine imports no renderer and cannot feed one (tested) |

## Licences and resources (brief §12)

Known risks are not expanded: eSpeak NG (GPL), Kokoro (synthetic training data), the Whisper ONNX export and the
missing root LICENSE are untouched by Part V. Part V adds no dependency, model, texture, sound or downloaded asset; it
uses the MakeHuman CC0 assets the character generator already uses and Blender 5.0.1 (GPL, run as an external tool, not
linked or distributed). blender-human-base-meshes and libigl were not used, so their pending reviews still apply.

## Found in Part V

What Part V's checks and renders found outside its own code, with the class each finding gets. None is fixed by
Part V unless the last column says so; every fix listed as class 4 changes the appearance of existing characters.

| finding | where | evidence | class | state |
| --- | --- | --- | --- | --- |
| `brown` eye texture is red (hue 10.5°, saturation 0.95) | MakeHuman catalogue mapping, Stage II | `npm run detail -- iris`; renders (VISUAL_VALIDATION F1) | 4 | default not changed: a new texture changes the fingerprint of every brown-eyed character. The opt-in profile `face-eye-oral@1.1.0` ([HEAD_AND_FACE_GENERATION.md](../character-system/HEAD_AND_FACE_GENERATION.md)) recolours the brown iris on request (hue 28°, saturation × 0.72) |
| eyeball 14.3–16.5 mm radius (adult 10.5–13.5) | MakeHuman eye proxy, Stage II fitting | `npm run detail -- check`: `eyes.eyeball-radius` FAIL on all three exports | 3 | default not changed (eye proxy refit is generator work). The opt-in profile `face-eye-oral@1.1.0` ([HEAD_AND_FACE_GENERATION.md](../character-system/HEAD_AND_FACE_GENERATION.md)) scales each eye to 13.0 mm on request |
| eyelid skin 3.4–3.6 mm inside the eye surface; lids not driven on vertical gaze | MakeHuman eye seating; rig drives the eyes only | `eyes.lid-clearance` FAIL, `eyes.lookUp` FAIL; renders F4 | 3 | eye rig contract lists lid follow as missing. The opt-in profile `face-eye-oral@1.1.0` ([HEAD_AND_FACE_GENERATION.md](../character-system/HEAD_AND_FACE_GENERATION.md)) adds lid follow by Blender drivers and keeps the lid lining outside the eye over a gaze sweep: `eyes.lid-clearance` 0.81 / 0.82 / 1.0 mm PASS on e2e-01/02/03; the GLB and Three.js carry the rule only as data (`fae_lid_follow`), combined gaze NOT TESTED |
| visible eye width 21.1 mm on e2e-03 (provisional 22–38) | Stage II senior/petite targets | `eyes.aperture`, `face.distance.eyeWidth` FAIL | 3 | not changed; with the opt-in `face-eye-oral@1.1.0` profile still FAIL (21.33 mm; the petite body scales the whole head) |
| upper incisors never visible (incisor display −1.3 mm; upper lip static) | facial rig, Stage II | renders F3, oral checks | 3 | jaw/facial rig contract lists the missing upper-lip control |
| closed bite: 674 crown pairs interpenetrate; tongue inside the teeth in every state (736–914 pairs) | MakeHuman teeth/tongue proxies | `oral.neutral.occlusion`, `oral.*.tongue` FAIL | 3 | default not changed; the visibility model hides teeth and tongue behind closed lips, so they never reach a picture closed. The opt-in profile `face-eye-oral@1.1.0` ([HEAD_AND_FACE_GENERATION.md](../character-system/HEAD_AND_FACE_GENERATION.md)) gives 0 crown pairs and 0 tongue × teeth pairs on the three e2e heads |
| teeth gums hit the mouth-pocket skin from jaw 15–22° (32–322 pairs, 35–90 mm behind the incisors) | oral cavity skin vs teeth proxy | `oral.jaw*.teeth-skin` FAIL | 3 | default not changed; whether a camera sees it is not measured. The opt-in profile `face-eye-oral@1.1.0` ([HEAD_AND_FACE_GENERATION.md](../character-system/HEAD_AND_FACE_GENERATION.md)) gives 0 teeth × skin pairs at jaw 0–30° |
| 84 hair vertices carry jaw-chain weight (hair moves up to 1.7 mm with the jaw) | Stage II hair weighting | `rig.scope.jaw15/22/30` FAIL | 3 | default not changed. The opt-in profile `face-eye-oral@1.1.0` ([HEAD_AND_FACE_GENERATION.md](../character-system/HEAD_AND_FACE_GENERATION.md)) moves the hair's jaw weights to `head` (hair vs head at jaw 30°: 0 mm) |
| appearance_gen `axis_for` reads stale reference tails: lookDown repeats lookUp in 17 of 68 appearance.json files | Stage II appearance generator diagnostics | `npm run detail -- expressions`; the same cause fixed in head_export 1.1.0 | 3 | fixed in round B1/C (`axis_for` reads the rest pose; diagnostics only, geometry and fingerprints unaffected). Cached default builds keep the old lookDown axis in `appearance.json` until rebuilt with force |
| visor preset `glass-visor` is opaque although it declares transmission 0.25 | look library | optics 1.1.0; renders F6 | 4 | model fixed (`optics.ts`); whether the visor should be see-through is a look decision |
| skin specular sheen under the chin on dark skin (e2e-02); female skin texture on a male body | skin material default; Stage II catalogue | renders F7 with A/B diagnostics | 4 | not changed |
| lash colour does not follow hair colour (e2e-03) | Stage II appearance | renders F10 | 4 | default not changed. The opt-in profile `face-eye-oral@1.1.0` ([HEAD_AND_FACE_GENERATION.md](../character-system/HEAD_AND_FACE_GENERATION.md)) tints the lashes with the hair colour (`lashesFollowHair`) |
| oral cavity reads flat and light; `short02` cap lumpy; ponytail crown seams | Stage II assets | renders F5, F8, F11 | 3 | not changed |
| visor reflections and edge refraction are not in the visibility model | renderer light transport | renders F12, F13 | 3 (Part VI) | recorded as limits; visibility classes unaffected |
| a face behind a visor drawn as refractive glass renders at 0.72 of its open-visor brightness (direct light does not pass refractive glass in Cycles); drawn as a thin sheet, 0.97–0.98 | production visor material (look preset drawn as a refractive solid) | renders F14 with three visor variants, two light rigs | 4 | not changed: drawing visors as thin sheets changes production renders (Part VI) |

## Left open by the face/eye/oral profile (round C2)

`face-eye-oral@1.1.0` is opt-in; nothing below affects a character built without it. Evidence:
[HEAD_AND_FACE_GENERATION.md](../character-system/HEAD_AND_FACE_GENERATION.md).

| item | evidence | class | state |
| --- | --- | --- | --- |
| with the profile the 65° side close-ups read worse than without it: a dark or reddish band nasal of the iris (inner-corner skin and socket lining 1.3–4 mm off the smaller eye), side lookDown reads as a slit; small dark specks at the inner end of the lifted upper lid in side lookUp | round C2 close-ups and their verification (renders not committed) | 4 | open; an owner decision before the profile is used in a shot with three-quarter eye close-ups. A socket-lining pull-in narrowed the visible eye on e2e-02 to 20.2 mm (FAIL) and was not kept |
| lid follow outside Blender: the GLB and Three.js carry the rule only as data (`fae_lid_follow` glTF extras) | `appearance_gen.py` | 3 (Part VI) | not read by any runtime |
| combined (diagonal) gaze; rigid lid region (upper fractions below the anatomical 1:1, estimates) | lid-lining sweep poses yaw and pitch alone | 3 | NOT TESTED / estimates |
| e2e-03 pupil reads dark red in lookDown; e2e-02 garment walk check 0.0201 FAIL without the profile, 0.0184 PASS with it | round C2 report | 3 | not investigated |
| no human verdict (C15) on the close-ups | — | 4 | open |

## Left open by the hair system (Part V)

What the hair and secondary-dynamics work of Part V leaves for later, with the same classes. Evidence:
[ADR-032](adr/ADR-032-hair-system.md), [VISUAL_VALIDATION.md](VISUAL_VALIDATION.md#hair),
[PERFORMANCE.md](PERFORMANCE.md#hair).

| item | evidence | class | state |
| --- | --- | --- | --- |
| hair dynamics are approximate (position-based; no hair–hair contact; contact friction is a position-level rule with one estimated coefficient, `CONTACT_FRICTION` 0.3, not a friction law). Worst single guide segment error with the 1.3.0 defaults (interleaved, 12 alternations): ≤ 1e-9 in the walk, run, head turn, jolt and wind tests; after a one-frame jolt of 60° pitch and 10 cm 0.11 % at 100 guides with no item (1.2.0: 177 %), 2.95 % at 400 guides with no item and 59 % on one frame in a hood at 400 guides (friction 0: 9.6 %; round C3 verification); 0.04 % while a helmet goes onto an afro; 0.1 % for short hair wedged between hood, head and neck (400 guides). 1.2.0: 15 % in the walk (long hair) | `tests/character-detail-dynamics.test.ts` (`hard-jolt`, `settled-start-matrix`, `settled-start-400`) | 2 | labelled `APPROXIMATION_LABEL` in every result; not a physical simulation; `HAIR_DYNAMICS_1_2_BEHAVIOUR` reproduces 1.2.0 bit for bit (34 of 34 scenario digests). The hood jolt spike is open |
| the dynamics were measured, not watched: no animated hair render | — | 2 (Part VI) | static renders only; "a successful static render is not proof of animated stability" |
| the head export has no torso. Since round C1 the torso collider comes from `blender/body_export.py` 1.0.0 (`npm run detail -- hair-body`, `hair/torso.ts`), not from a scratch dump; the `hair-sequence` groom leaves that torso surface out because the dynamics does not carry it, and its body colliders turn with the head (a head turn there is a rigid whole-body turn) | `tests/character-detail-hair-surfaces.test.ts`; `src/cli/detail-hair.ts` | 2 | the torso is not part of the head export |
| `RESTING` (strands on the body go down its front or back) is a grooming rule, not friction. Hair dynamics 1.3.0 adds contact friction at every contact (head, neck, shoulders, inside a helmet or hood; `CONTACT_FRICTION` 0.3, an estimate). On an upright still body friction does not move groomed hair; it slows how motion slides hair away, and in the settled-start pre-roll it changes where hair comes to rest (friction 0 instead of 0.3: up to 2.3 mm with no item, 7.0 mm in a helmet, 12.4 mm in a hood; with friction 0 long hair in a hood does not come to rest) | ADR-032; regression test on a synthetic trapezius; `tests/character-detail-dynamics.test.ts` (contact friction, settled start) | 2 | kept; replace both with a contact model if one is built |
| hood container: since collision 1.1.0 built from the head surface plus clearance (`hoodContainerFromSurface`; the ellipsoid proxy stays as `hoodContainer`). Minimum clearance on the long groom +28.8 mm (ellipsoid: −30.7 mm; target `HOOD_CLEARANCE` 30 mm, a radial clearance (along the ray from the centre; since collision 1.2.0 kept at the real skin and roots, the nearest wall distance is smaller: 21.5 mm on e2e-01), the closing pass and interpolation lose about 1 mm), head skin points outside 0 of 2014 (ellipsoid: 162 of 2028). The hair dynamics content key does not hash the container `surface` (latent: the CLI builds a fresh checkpoint store per run). When the hood goes up, long hair jumps about 270 mm in one frame (equipment-on handling; also before round C1) | `tests/character-detail-hair-surfaces.test.ts`; round C1 verification | 3 | a hood garment's own inner surface would still be better; the key and the hood-up jump are open |
| LOD colour and L3 shape. Per-style colour gains (`HAIR_RENDER_CALIBRATION` 1.0.0, `detail_views.py` 1.5.0): 20 of 28 style/level pairs within ΔE 3 (CIE76) of L0 at three-quarter and far distance; bob, braid, buzz and short L2 and hybrid stay lighter than L0 even at gain 0 (skin shows through the cards). L3 (representations 1.3.0): parting see-through cells 0 (were 1994/1985/881 for long/bob/short), hairline largest step 1.5° (long, bob, short) and 0.5° (others); the side step grew (buzz 13.5°, ponytail and braid 13°, afro 17.5°) because the envelope follows the scalp outline; afro L3 still reads as a mushroom with a brim (lumpiness 0.69 mm) | `npm run detail -- hair-colour`; `src/engines/character-detail/hair/render-calibration.ts`; round C1 contact sheet (not committed) | 3 | the eight exceptions need card coverage matched to L0; ΔE compares mean colours only |
| a head tilted at frame 0, or an item worn from frame 0: the settled start (1.3.0 default) pre-rolls the frame-0 pose until still. Every case of {no item, helmet, hood} × {pitch 15°, 30°, −20°, roll 30°} × {short, long, afro} moves no guide point more than 0.001 mm a frame from frame 1, at 100 and at 400 guides (1.2.0: long hair up to 7.8 mm a frame at 30° pitch). The pre-roll takes 9–40 frames once per sequence, 0.05–4.4 s per case at 400 guides on the shared 4-vCPU machine (load 4–13). The settled state is path-dependent: `settleDamping` 0.1/0.6/1 instead of 0.3 moves it by up to 3.7 mm with no item, 3.9 mm in a helmet and 12.1 mm in a hood | ADR-032, Limitations; `tests/character-detail-dynamics.test.ts` (settled start per item × tilt; 400 guides) | 2 | resolved for the 36 measured still-head cases; moving starts with items and the bob, ponytail, buzz and braid styles under tilt are NOT TESTED; `restOrientation` is still accepted |
| accessories (pendant, badge, antenna): since secondary 1.2.0 the chains stay out of the sequence's body capsules (chest, neck, shoulders), with frictionless contacts, and start settled. A link segment can still cut a capsule edge when a link is longer than the capsule's curvature allows (not the case for the presets). Secondary spring constants are estimates | `secondary.ts`; `tests/character-detail-secondary.test.ts` | 3 | recorded in every result's `source` fields |
| production hair is still the catalogue's MakeHuman cards; using the hair system in a production workflow | brief §1 | 4 | not activated |
