# Generated bodies in productions (`cast[].body`)

This was approved by the owner on 2026-12-06 (internal Stage 2 Part II, global stage 3). The owner also approved "any
production using a generated body". The protected productions ARCHIVE 001–003 never use one: the validator refuses it.

A cast member can name a character spec. The body generated from that spec then replaces the library character's
MakeHuman macro body in the cinematic build:

```json
"cast": [
  { "id": "operator", "character": "operator-ops11", "role": "Operator",
    "body": "config/characters/testbed/testbed-operator-athletic.json" }
]
```

The field is optional and has no default. Without it, nothing changes: the same definitions, identity hashes, cache
keys and identity assets as before (`tests/cast-body.test.ts`).

## What the field does and does not change

| | With `body` |
|---|---|
| Body shape, proportions, segment lengths | from the generated body (C1-checked against its spec) |
| Rig | the generator's rig: the same MakeHuman default skeleton and bone names, fitted to the generated body; shoulder weights smoothed as in DEFORMATION.md |
| Costume (sealed suit, helmet, gloves, modules) | unchanged: `costume.dress` dresses the generated body as it dresses the macro body |
| Height | the character's `height`; the spec's stature must match within 5 mm (`GENERATED_HEIGHT_TOLERANCE`), or the validator refuses it, because locomotion and framing use the character's height |
| Face, eyes, teeth | not used: the sealed suit's hood and visor cover the face, so `body.blend` holds only the rig and body |
| Three.js | draws the body only through the shared identity model (`threejs.cinematicIdentities` / `FAE_CINEMATIC_IDENTITIES=1`); otherwise it draws the procedural character, and the validator warns about this |
| Characters without a cinematic build | refused: only the cinematic builder uses a generated body |

## How it flows

1. **Validation**: `castBodyIssues` in `src/engines/character/cast.ts`, called by the story validator. It refuses:
   - a body in a protected production;
   - a spec that cannot be read or parsed;
   - a stature mismatch;
   - a character without a cinematic build.
2. **The drawn character**: `castCharacter(spec, castId)` returns the library definition with
   `cinematic.generated = { spec, requestHash, generator, blend }`. The definition is a copy; the library is never
   modified. The request hash is computed from the spec alone, so this step needs no Blender. Equal requests build
   equal geometry from the same generator sources and asset files, as checked by `character generate --repeat`.
   - `generator` names the provider, its version and those two inputs: `mh-skeletal@1.5.0+<source key>.<asset key>`
     ([BLENDER_GENERATION_PIPELINE.md](BLENDER_GENERATION_PIPELINE.md), "Versions"). An edit of `body_gen.py` or a
     changed MakeHuman file therefore changes the identity hash, and with it the identity asset, the scene-build cache
     and the shots of the cast member, without a new provider version. A cast member without `body` has no such record,
     so none of its keys changes.
   - `blend` is `output/_characters/<id>/<requestHash>/body.blend` wherever the output directory is. `builder.py`
     (`run_path`) reads `output/…` in the run's output directory, which FAE passes to every Blender it starts as
     `FAE_OUTPUT_DIR`. No key of the drawn character depends on that directory.

   Every consumer that turns a cast member into a drawn character uses this function:
   - the Cycles contract (`resolveCharacters`, `cyclesBlockers`);
   - the shot cache key (`visualShotKey`);
   - the identity models.
3. **Generation**: `ensureGeneratedBodies` in `src/pipeline/generated-bodies.ts` runs in the stage `bodies`, after the
   preflight and before anything is drawn, and again (finding them ready) before the identity models are built.
   - It measures the legs and the feet of the body in its costume (its identity asset, built then), because the locomotion
     plan stands on them, unless they are measured on the current build already: in the committed
     `src/engines/character/measurements.json` (the bodies that committed specs name) or in `measurements.json` beside
     `body.blend`. The plan reads the record of the current build, wherever it is; a record of another build is only an
     estimate, and the validator says so.
   - When a foot was measured in this stage, the spec and the preflight are checked again on it: a walk that the estimated
     foot allowed and the drawn legs cannot make stops the run here, not in the next run.
   - It generates any missing body into `output/_characters/<id>/<requestHash>/`, the same place `character
     generate` writes to, so a body reviewed there is the one the film uses.
   - A body on disk is used by the generator's own rule ([BLENDER_GENERATION_PIPELINE.md](BLENDER_GENERATION_PIPELINE.md)
     step 3): the same request, generator version, Blender, generator sources and asset files; the diagnostic views do
     not matter here. Any other body, and one whose generation did not finish, is generated again in the same directory.
     The log and preflight (`characters.bodies`) say why. `inspectGeneratedBody` applies the rule and generates nothing;
     without a usable Blender a run stops instead of using a body made from something else. The rule compares the pinned
     Blender version. Only an explicit choice (`FAE_BLENDER`, `cycles.blender`) is asked for its version: every inspection
     of a body on disk then starts `<blender> --version`, which takes a second or two.
   - One run at a time generates in a body's directory (the directory lock `.run.lock`, which also keeps two processes
     apart). Two films that share a character, or a film and `character generate`, take turns: the second waits, logs that
     it does, and then applies the rule to what the first left, so the body is generated once. Cancelling a run also ends
     its wait.
   - Aborting the run stops the Blender that generates. A stopped generation leaves no result to reuse.
   - It **refuses a body that fails C1 or C4**.
   - It reports a C10 failure but does not refuse it, because C10 is judged relative to the base asset
     (DEFORMATION.md).
4. **Blender**: `builder._fresh` sees `cinematic.generated`. It appends the rig and body from `body.blend` (written by
   `body_gen.py` in the bind pose), names them as `mh.build` would, checks that the body is skinned to the rig, and
   then dresses them. Both the build cache key and the identity hash include the record, and the record carries the
   request hash and the keys of the generator's sources and assets.
5. **Identity assets**: an asset with a generated body is named `<character>-gen-<request8>-<identityHash>-<sourceHash>`.
   This keeps it apart from the library character's asset. The superseded-asset pruning now matches the base name
   exactly (`staleIdentityAssets`). Before, a prefix test would have taken `operator-ops11-gen-…` for a stale asset of
   `operator-ops11` and deleted it. The record goes to `identity_asset.py` as a file, because a generated body is not
   in `identities.json`.

## Blender versions

`body.blend` is written by the generation role (Blender 5.0.1) and appended by the production role. Both were
tested:

- with production on 4.5.17 (before the re-baseline): the identity assets of both testbed bodies were built by
  4.5.17 from the 5.0.1 files, with no warnings in the log, so an older Blender reads them;
- with production on 5.0.1 (after the re-baseline, [../BLENDER_ENVIRONMENT.md](../BLENDER_ENVIRONMENT.md)): the
  testbed was rendered again (below).

The assets' measurements differ from the library assets as the specs ask: for example, operator forearm 0.2846 m
against 0.2767 m.

`bodyMeshHeight` in the identity asset is the height of the rest mesh. For a generated body that is the generator's
bind pose (1.778 m for the 1.79 m operator: the legs are not quite straight in the bind pose). The stature C1
judges, 1.7893 m, is measured in P0 with straight legs.

## Testbed

`testbeds/testbed-generated-body` copies `testbed-material-parity`: the same lab, light and camera, with three cast
members:

- the researcher keeps the library body;
- the operator uses `config/characters/testbed/testbed-operator-athletic.json` (1.79 m, age 30, athletic, long arms,
  broad shoulders);
- the security officer uses `config/characters/testbed/testbed-security-heavy.json` (1.84 m, age 32, heavy, short legs).

Both bodies pass C1 and C4. The first versions, aged 34 and 48, failed C4: the operator had 2 new eyelash pairs, and
the security officer had compressed seat edges (0.42). The production would have refused them. The ages were lowered
rather than the gates.

C10 (relative) is reported, never refused. At the renders of 2026-12-06 below it was reported for both bodies. In
package X19's run R2g (2026-12-20; provider `mh-skeletal@1.5.0` on Blender 5.0.1, generator sources
`e3f1f614a8f48960`) only the operator's body fails it
([../production/SCENARIOS.md](../production/SCENARIOS.md) §8). In that run's body reports the operator (request
`f56baecc404eaba0`, geometry `df0cd86a9326875a`) passes 23 of the 24 C10 checks and fails `sit.newIntersections`,
314 new intersections against the reference's 306; the security officer (request `0e1c8e2afb406ad4`, geometry
`87785c9833a2f20c`) passes all 24. The run logs `C10 fails against its reference (reported, not refused)` for the
operator only.

Render (look-dev stills, both renderers):

```bash
npx tsx src/cli/lookdev-cycles.ts testbed-generated-body preview S01:1 S02:1 S03:1
```

The results and the comparison with the library bodies are in BENCHMARK_BODIES.md ("Generated bodies in a production").

After the production re-baseline the testbed was rendered again on 5.0.1 (run `20261206-213654`, the same three
stills). Both identity assets were rebuilt by 5.0.1, because the source hash includes the production Blender. The
superseded 4.5.17 assets of the two generated variants were pruned, and the library characters' assets were left
alone. The builder printed `FAE_GENERATED_BODY` for both cast members. The log has no warning beyond the expected
ones: C10 reported for both bodies, and the set's haze cone left out of the Cycles export as before. In the stills,
Cycles and the Three.js shared model draw the generated bodies. Three.js without the shared model draws the
procedural character, as the validator warns.
