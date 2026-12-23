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
| `configHash` | Hash of the shot's visual spec, environment version, cast, format, seed and production look. Narration and descriptions are excluded. |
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

### Newest references (2026-12-22 and 2026-12-23)

| Entries | Run | Quality | Commit | Why |
|---|---|---|---|---|
| volumetric-corridor 3.0.0, rim-steam-metal 2.1.0 | `20261222-232030` | preview, Cycles `review` | 2f350fe | set service-corridor 1.1.0 (paint level with the floor); the stance locomotion 2.0.0 plans |
| emergency-smoke 3.0.0, industrial 3.0.0 | `20261222-233728` | preview, Cycles `review` | 9c8feb8 | sets biotech-lab and service-corridor 1.1.0 (paint level with the floor, a stool clear of the desk); the stance |
| lab 1.2.0, direct-indirect 1.2.0 | `20261223-000530` | preview, Cycles `review` | 4d13283 | the stance |
| suit-character 1.2.0, dof-composition 1.2.0 | `20261223-003105` | preview, Cycles `review` | 4d13283 | the stance |
| exterior-grade 1.2.0 | `20261223-005936` | preview, Cycles `review` | 4d13283 | the stance |
| night-exterior 2.0.0 | `20261222-210815` | preview, Cycles `review` | 03d1df1 | set research-platform 1.1.0 (deck lines level with the floor); the stance |

All runs are of `testbed-cinematic-reference`, with Blender 5.0.1. Against the references before them `check` reported: industrial
within every limit; volumetric-corridor by 0.0001 of luminance in its nearly black reflective region (Three.js); rim-steam-metal by
the luminance of the figure in Cycles (0.0463 to 0.0417); emergency-smoke by the luminance of the figure (0.0464 to 0.0492) and of
the reflective region (0.0352 to 0.0330) in Cycles; night-exterior by its figure (ΔE at most 2.02 in Cycles). The figure stands in the
stance that locomotion 2.0.0 plans, so it moved with its shadow and its reflection; in the sets only the edges of the painted lines
differ. In lab, suit-character, dof-composition, direct-indirect and exterior-grade the frame and the figure stayed within ΔE 2; the
largest changes are in their small reflective regions, which the figure now covers differently (lab in Cycles: luminance 0.0073 to
0.0237, ΔE 10.7, in 2 % of the frame). The pairs of the nine entries of the runs of 2f350fe and later were looked at: figure, set
and light read as before.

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

