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
  engine is unchanged.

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
| e2e-02 / e2e-03 stop at `grasp-choice` | motion, Part IV | FAIL on 2 of 3 bodies | 3 | Not worked on; Part V uses only the walking frames before `grasp-choice` on those bodies and the full track on e2e-01 |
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
| `brown` eye texture is red (hue 10.5°, saturation 0.95) | MakeHuman catalogue mapping, Stage II | `npm run detail -- iris`; renders (VISUAL_VALIDATION F1) | 4 | not changed: a new texture changes the fingerprint of every brown-eyed character |
| eyeball 14.3–16.5 mm radius (adult 10.5–13.5) | MakeHuman eye proxy, Stage II fitting | `npm run detail -- check`: `eyes.eyeball-radius` FAIL on all three exports | 3 | not changed (eye proxy refit is generator work) |
| eyelid skin 3.4–3.6 mm inside the eye surface; lids not driven on vertical gaze | MakeHuman eye seating; rig drives the eyes only | `eyes.lid-clearance` FAIL, `eyes.lookUp` FAIL; renders F4 | 3 | eye rig contract lists lid follow as missing |
| visible eye width 21.1 mm on e2e-03 (provisional 22–38) | Stage II senior/petite targets | `eyes.aperture`, `face.distance.eyeWidth` FAIL | 3 | not changed |
| upper incisors never visible (incisor display −1.3 mm; upper lip static) | facial rig, Stage II | renders F3, oral checks | 3 | jaw/facial rig contract lists the missing upper-lip control |
| closed bite: 674 crown pairs interpenetrate; tongue inside the teeth in every state (736–914 pairs) | MakeHuman teeth/tongue proxies | `oral.neutral.occlusion`, `oral.*.tongue` FAIL | 3 | not changed; the visibility model hides teeth and tongue behind closed lips, so they never reach a picture closed |
| teeth gums hit the mouth-pocket skin from jaw 15–22° (32–322 pairs, 35–90 mm behind the incisors) | oral cavity skin vs teeth proxy | `oral.jaw*.teeth-skin` FAIL | 3 | not changed; whether a camera sees it is not measured |
| 84 hair vertices carry jaw-chain weight (hair moves up to 1.7 mm with the jaw) | Stage II hair weighting | `rig.scope.jaw15/22/30` FAIL | 3 | not changed |
| appearance_gen `axis_for` reads stale reference tails: lookDown repeats lookUp in 17 of 68 appearance.json files | Stage II appearance generator diagnostics | `npm run detail -- expressions`; the same cause fixed in head_export 1.1.0 | 3 | not changed (generator outside Part V); the expressions judge flags it |
| visor preset `glass-visor` is opaque although it declares transmission 0.25 | look library | optics 1.1.0; renders F6 | 4 | model fixed (`optics.ts`); whether the visor should be see-through is a look decision |
| skin specular sheen under the chin on dark skin (e2e-02); female skin texture on a male body | skin material default; Stage II catalogue | renders F7 with A/B diagnostics | 4 | not changed |
| lash colour does not follow hair colour (e2e-03) | Stage II appearance | renders F10 | 4 | not changed |
| oral cavity reads flat and light; `short02` cap lumpy; ponytail crown seams | Stage II assets | renders F5, F8, F11 | 3 | not changed |
| visor reflections and edge refraction are not in the visibility model | renderer light transport | renders F12, F13 | 3 (Part VI) | recorded as limits; visibility classes unaffected |
| a face behind a visor drawn as refractive glass renders at 0.72 of its open-visor brightness (direct light does not pass refractive glass in Cycles); drawn as a thin sheet, 0.97–0.98 | production visor material (look preset drawn as a refractive solid) | renders F14 with three visor variants, two light rigs | 4 | not changed: drawing visors as thin sheets changes production renders (Part VI) |

## Left open by the hair system (Part V)

What the hair and secondary-dynamics work of Part V leaves for later, with the same classes. Evidence:
[ADR-032](adr/ADR-032-hair-system.md), [VISUAL_VALIDATION.md](VISUAL_VALIDATION.md#hair),
[PERFORMANCE.md](PERFORMANCE.md#hair).

| item | evidence | class | state |
| --- | --- | --- | --- |
| hair dynamics are approximate (position-based, no hair–hair contact, no friction); worst single guide segment stretched or compressed by up to 15 % in the walk (long hair) | `tests/character-detail-dynamics.test.ts` measures | 2 | labelled `APPROXIMATION_LABEL` in every result; not a physical simulation |
| the dynamics were measured, not watched: no animated hair render | — | 2 (Part VI) | static renders only; "a successful static render is not proof of animated stability" |
| the head export has no torso: the renders' torso collider is ray-cast from a body dump made outside the engine | VISUAL_VALIDATION, Hair | 2 | the engine accepts any radial surface (`radialSurfaceFromMesh`); exporting the torso with the head is Part VI work |
| `RESTING` (strands on the body go down its front or back) is a grooming rule, not friction | ADR-032; regression test on a synthetic trapezius | 2 | kept; replace with a contact model if one is built |
| hood container is a proxy (head ellipsoid + clearance); where it is tighter than the head the strands stay outside it (solids win) | hood renders; hair test "hood" | 3 | a hood garment's own inner surface should replace the proxy |
| L2 cards and the L3 envelope differ from L0 by ΔE 3–9 (CIE76, shared hair pixels); L3 has a small see-through notch at the parting of long hair, a stair-stepped hairline at three-quarter distance, and reads as a lumpy cap on the afro | VISUAL_VALIDATION, Hair (LOD colour) | 2 | `MESH_HAIR_GAIN` 0.65 is one compromise for all styles; per-style calibration would need more renders |
| a head tilted at frame 0 makes the groomed hair settle under gravity in the first frames (30° pitch: long hair 22.9 mm, 29 frames) | ADR-032, Limitations | 2 | the caller passes the starting orientation as `restOrientation`; a groom per orientation is not built |
| accessories (pendant, badge, antenna) do not collide with the body; secondary spring constants are estimates | `secondary.ts` | 3 | recorded in every result's `source` fields |
| production hair is still the catalogue's MakeHuman cards; using the hair system in a production workflow | brief §1 | 4 | not activated |
