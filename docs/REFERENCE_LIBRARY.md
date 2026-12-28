# Master reference library (Part 4, §6)

These are the controlled scenes every visual change is judged against. The registry is
`testbeds/reference-library.json` and the code is `src/pipeline/reference-library.ts`.

```bash
npx tsx src/cli/reference-library.ts status                      # consistency and coverage
npx tsx src/cli/lookref.ts testbed-cinematic-reference preview     # render the scenes in both renderers
npx tsx src/cli/reference-library.ts check  output/testbed-cinematic-reference/lookref/<run>
npx tsx src/cli/reference-library.ts record output/testbed-cinematic-reference/lookref/<run> --change "why"
```

## What each entry holds

| Field | Meaning |
|---|---|
| `id`, `version` | A stable name and a SemVer. A new major version means the scene itself changed; a new minor means a new reference measurement of the same scene. |
| `testbed`, `shot` | The scene: a shot of a testbed spec (stable config: camera, lights, look, materials, characters, environment). |
| `covers` | The categories of the brief (§6) it tests. |
| `renderers` | `threejs`, `cycles`, or both. |
| `kind` | `lookref`: a still compared between the renderers. `temporal`: a moving window against a high-sample reference. |
| `configHash` | Hash of the shot's visual spec, environment version, cast, format, seed, the shot that gives its scene the seed (where that is another one) and production look. Narration and descriptions are excluded. |
| `reference` | The run that produced the reference output, its quality and commit, the committed sheet, and the measurements (mean luminance and Lab of the frame, figure, set and reflective regions per renderer). |
| `limitations` | What the scene does not show, or where the renderers knowingly differ. |
| `history` | One line per version: date and why. |

**Traceability.** `tests/reference-library.test.ts` recomputes every `configHash` from the testbeds. A changed scene
fails the test until it is recorded as a new version, with its history line and a new reference.
`npm run fae -- validate` still checks each testbed spec itself.

**Versioned assets.** A scene's assets are pinned through its spec:
- look components are `id@version`;
- environments carry a version (`catalog.ts`, part of `configHash`);
- characters are versioned identities;
- the Cycles adapter, the pinned external assets and the Blender version are in the Cycles cache key.

## Coverage

| Category (§6) | Scenes | Note |
|---|---|---|
| lab | lab, metal-glass, temporal-walk | |
| spaceship | suit-character | **No spaceship set exists.** The sci-fi control-centre interior stands in. A real spaceship set would be a new environment (creative). |
| industrial | industrial (S11, Part 4) | **No industrial set exists.** The corridor's plant room with the `industrial-dust` look stands in. |
| corridor | volumetric-corridor | |
| material close-ups | material-closeup, temporal-closeup-push | |
| glass, metal | metal-glass, rim-steam-metal | |
| character | lab, suit-character, dof-composition, temporal-walk | |
| rim | suit-character, rim-steam-metal, temporal-steam-orbit | |
| smoke / steam | emergency-smoke, rim-steam-metal, temporal-steam-orbit | |
| night | night-exterior (S12, Part 4) | rain is Three.js-only |
| dark | volumetric-corridor, direct-indirect, industrial | |
| high contrast | emergency-smoke, direct-indirect | |
| indirect light | direct-indirect | |
| deep atmosphere | volumetric-corridor, rim-steam-metal, exterior-grade, night-exterior, temporal-steam-orbit | |
| moving subjects | temporal-walk | |
| moving cameras | temporal-walk, temporal-steam-orbit, temporal-closeup-push | |

S11 and S12 were appended to `testbed-cinematic-reference` in Part 4. The keys of S01–S10 are unchanged, because a
shot's key depends on its own index and fields.

## Reference outputs

Images are not stored in git beyond small sheets in `docs/reference-scenes/` (docs/ASSET_STRATEGY.md). A
reference is the run directory under `output/` that the measurements came from (rebuilt with `lookref` on any
machine), the measurements themselves in the registry, and a committed sheet.

### Newest references (2026-12-22 to 2026-12-28)

| Entries | Run | Quality | Commit | Why |
|---|---|---|---|---|
| lab 2.0.0, metal-glass 2.0.0, material-closeup 2.0.0, direct-indirect 2.0.0 | `20261228-123947` | preview, Cycles `review` | b015340 | laboratory layout 1.1.0: the terminal stands behind its keyboard; one seed for the set of a scene |
| dof-composition 2.0.0, rim-steam-metal 3.0.0, industrial 4.0.0 | `20261228-123947` | preview, Cycles `review` | b015340 | one seed for the set of a scene |
| suit-character 1.3.0 | `20261224-062754` | preview, Cycles `review` | b85ccae | straight legs, arms clear of the body |
| volumetric-corridor 3.1.0, exterior-grade 1.3.0 | `20261224-065031` | preview, Cycles `review` | 454dbf2 | the same |
| night-exterior 2.1.0 | `20261224-071148` | preview, Cycles `review` | 03da9d9 | the same |
| emergency-smoke 3.0.0 | `20261222-233728` | preview, Cycles `review` | 9c8feb8 | within every limit on 2026-12-24 (run `20261224-065828`), so not recorded again |
| temporal-walk 2.0.0 | `20261228-135727` | Cycles, 1/4 size, 6 frames, 128-sample reference | b015340 | laboratory layout 1.1.0 |
| temporal-closeup-push 2.0.0 | `20261228-135727` | Cycles, 1/4 size, 6 frames, 128-sample reference | b015340 | laboratory layout 1.1.0 and one seed for the set of a scene |

The temporal runs are of `testbed-temporal-reference` (`output/_bench/temporal/<run>`), all others of
`testbed-cinematic-reference`; all with Blender 5.0.1. The measurements of the temporal run are in
[TEMPORAL_QUALITY.md](TEMPORAL_QUALITY.md), its sheet is
[temporal-reference-20261228.jpg](reference-scenes/temporal-reference-20261228.jpg).

The seven still references of 2026-12-28 have a new configuration, not a new look: `check` found every region of the run within
the limits of the references before it, and the largest move is ΔE 0.6 (the reflective region of metal-glass in Three.js,
luminance 0.0608 to 0.0587). All seven pairs were looked at. The two causes:

- the terminal of the laboratory stands 22 cm further back (alone it moves lab, the first shot of its scene, by less than ΔE 0.05);
- the dressing, the props and the materials of a set take the seed of the first shot of their scene, so the later shots of a scene
  show other stains and objects than before, and the same ones as the first.

What moved from the references of 2026-12-22 and 2026-12-23 to those of 2026-12-24 is the figure: it stands on straight legs,
its hip 12 mm (researcher) to 13 mm (operator) higher, and in Cycles its arms hang clear of the body. lab and exterior-grade
were rendered once more from the code of the old references (4d13283): `check` found both within every limit, so nothing in the
machine or in Blender moved, and beside the figure the two pictures of these scenes are the same. The figure covers other parts
of the set, which moves the small regions most:

- lab in Cycles: the set from luminance 0.0276 to 0.0351 (ΔE 3.0), the reflective region, 2 % of the frame, from 0.0237 to 0.0811
  (ΔE 17.1); in Three.js the reflective region by ΔE 3.1. The figure is 7 % (Three.js) and 6 % (Cycles) darker, ΔE at most 1.7: that
  is the choice of the lamps that cast shadows, since a run of the code before it (ab5f46b) kept the old luminance of the figure;
- exterior-grade in Cycles: figure ΔE 2.5, set ΔE 2.9, reflective region ΔE 2.0. The snow shows between the arms and the body;
- every other region stayed within ΔE 2 and is reported for its luminance alone, most of them nearly black (direct-indirect 0.0009
  to 0.0024, dof-composition 0.0002 to 0.0009).

The pairs of all ten entries of 2026-12-24 were looked at: figure, set and light read as before. The versions of the sets lab-interior,
control-center and observatory rise together with the last change of the sets; the entries that use them are recorded again then.

The references before these (2026-12-22 and 2026-12-23) followed the stance that locomotion 2.0.0 plans and the sets whose painted
lines lie level with the floor: volumetric-corridor 3.0.0, rim-steam-metal 2.1.0, emergency-smoke 3.0.0, industrial 3.0.0,
night-exterior 2.0.0, and lab, direct-indirect, suit-character, dof-composition and exterior-grade 1.2.0. Their dates and reasons are
in the history of each entry in `testbeds/reference-library.json`.

Before that, volumetric-corridor, emergency-smoke, rim-steam-metal and industrial moved to the 1.2.0 looks, whose rigs stand inside
the room ([REFERENCE_SCENES.md](REFERENCE_SCENES.md#rigs-inside-the-rooms-s04-s05-s08-s11)): version 2.0.0, runs `20261222-140809` and
`20261222-142708`, sheet [rigs-in-room.jpg](reference-scenes/rigs-in-room.jpg).

### First references (Part 4, library 1.0.0)

| Kind | Run | Quality | Commit | Sheet |
|---|---|---|---|---|
| lookref (12 scenes) | `output/testbed-cinematic-reference/lookref/20261206-131419` | preview, Cycles `review` | 3fb460f | [reference-library.jpg](reference-scenes/reference-library.jpg) |
| temporal (3 scenes) | `output/_bench/temporal/20261206-120502` | Cycles, 1/4 size, 6 frames, 128-sample reference | 79cacbb | [temporal-reference.jpg](reference-scenes/temporal-reference.jpg) |

The sheet shows the Part 4 run:

![S01–S12, Three.js | Cycles per scene](reference-scenes/reference-library.jpg)

- The lookref entries store their measurements: mean luminance and Lab of the frame, figure, set and reflective
  regions per renderer. `check` compares a new run against them.
- The temporal entries point to the benchmark run. Their measurements are in [TEMPORAL_QUALITY.md](TEMPORAL_QUALITY.md).
  `check` does not compare temporal runs automatically yet: re-run `cycles-temporal` and compare the table.
- The new scenes S11 (industrial stand-in) and S12 (night exterior) were checked on the sheet. Both read: the figure
  is placed and lit, and the set is recognisable. In S12 the figure is front-lit in Three.js and a silhouette in
  Cycles; that is recorded as a limitation, not tuned.
- The reference measurements are of this machine (4 vCPU, no GPU, SwiftShader; Blender 5.0.1 since the 1.1.0
  references, 4.5.17 before). On another machine,
  re-record (`record`) before comparing: the `referenceQc` limits absorb small cross-machine differences, not a
  different GPU path.

