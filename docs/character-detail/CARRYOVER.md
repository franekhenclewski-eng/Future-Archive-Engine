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
| H1 corrective continuity on animation | deformation, Part III–IV | FAIL for animation | **1 → 2** | Cause measured (iterated pair search amplifies the skin's motion up to 35×; continuous, not switching). Experimental `skin-contact` 3.0.0 removes the cause (continuous, bounded gain) but passes C10 only 337 of 384, so not default. Safe boundary established and tested: Part V never consumes corrected positions; no corrective moves the head region (0 mm on every track frame). Default stack still **FAIL** ([TEMPORAL.md §9](../deformation/TEMPORAL.md), [ADR-028](../deformation/adr/ADR-028-volumetric-contact-and-safe-boundary.md)) |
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
