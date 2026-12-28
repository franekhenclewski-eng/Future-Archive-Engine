# Blender environment

FAE runs Blender headless (`-b --factory-startup`) for two jobs. Each job is a **role** pinned to one exact
version in [config/blender.json](../config/blender.json) (read by `src/engines/cycles/blender-env.ts`).

| Role | Version | Used by | Why this version |
|---|---|---|---|
| `production` | 5.0.1 (since 2026-12-06; was 4.5.17 LTS) | Cycles shots, parity, the reference library, identity assets, lookref | the owner approved the move; the reference library was re-baselined on it (below) |
| `generation` | 5.0.1 | the internal Stage 2 (global stage 3) body generator (`character.ts generate`, [character-system/BLENDER_GENERATION_PIPELINE.md](character-system/BLENDER_GENERATION_PIPELINE.md)) | new work with no recorded outputs to protect; installed and checked in internal Stage 2 Part II (decision D5) |

4.5.17 stays in `installs` and on disk, for comparison and for rendering an older reference again
(`FAE_BLENDER=/opt/blender-4.5.17-linux-x64/blender`). `scripts/setup-blender.sh` without an argument installs only
the versions a role names, now 5.0.1; `scripts/setup-blender.sh 4.5.17` installs the old one.

`findBlender(cfg, env, role)` (`src/engines/cycles/blender.ts`) returns the install whose `--version` equals the
role's pin. Installing another Blender changes nothing until the config says so. `FAE_BLENDER` (or
`render.json` `cycles.blender`) still overrides every role for one session. An explicit path is used even if its
version differs from the pin, and the report records the version that was used.

## Installing

```bash
scripts/setup-blender.sh
```

The script installs every version a role names (`scripts/setup-blender.sh 5.0.1` installs one). It is idempotent:
an install whose binary already reports the pinned version is left alone. Archives come only from
`download.blender.org/release/` (the config schema refuses any other host). Each archive is checked against the
SHA-256 pinned in the config before extraction. The pinned values were copied from the official `.sha256` files of
the release folders. Archives are kept in `~/.cache/fae/blender` and nothing is deleted.

Checked in this session: the 5.0.1 archive was downloaded from the official URL together with the release's
`blender-5.0.1.sha256`. Its SHA-256 (`8019580e…0b09`) matches both that file and the config. The script's
idempotent path ran: both versions were present and nothing was downloaded.

**Download branch, end to end (2026-12-06).** The script ran unchanged from a copy of the repository whose config
pointed the 5.0.1 install into a temporary directory, with an empty archive cache (`HOME` in the same temporary
directory), so the real installs were not touched:

1. It downloaded the 356 MB archive from `download.blender.org` (about 3 s).
2. `sha256sum -c` printed `OK` for the pinned hash.
3. It extracted the archive, and the new binary reported `Blender 5.0.1 (hash a3db93c5b259 built 2025-12-16)`.
4. A second run printed `5.0.1 already installed` and downloaded nothing. Both runs exited 0.

The temporary install and archive were deleted afterwards. CI has no Blender, so this is a manual check, not a test.

## Blender 5.0 API changes that affect FAE

| Change in 5.0 | Where FAE meets it | What the code does |
|---|---|---|
| The compositor is a node group (`scene.compositing_node_group`) with a Group Output; `scene.node_tree` is gone | `render_contract.py` (glare/bloom stage of Cycles frames) | `_compositor(scene)` builds the group on 5.x and uses the scene tree on 4.x |
| Glare node: `glare_type`, `quality` and friends are node **inputs**, not properties | same | set as inputs on 5.x, as properties on 4.x |
| `Material.use_nodes` is deprecated (always node-based) | material builders | left as is on 4.5; on 5.0 the deprecation is a warning, not an error |
| Volume rendering changes (5.0 release notes) | atmosphere in Cycles | measured in the re-baseline: the fog, smoke and steam scenes (S04, S05, S08, S10, S11, S12) stay inside the reference limits |
| `Action.fcurves` is gone. Actions are slotted (since 4.4): the F-curves live in `action.layers` → `strips` → the channelbag of a slot (`strip.channelbag(slot)`), and 4.4–4.5 kept `Action.fcurves` only as a legacy proxy | `render_contract.py` (character keys set to linear), parity `_neutral` (mutes the keyed exposure curve), PoC `scenes.py` | every caller reads F-curves through `src/engines/cycles/blender/anim_compat.py`: `animation_fcurves(id)` takes the channelbag of the slot assigned to the object, and a legacy action (before 4.4) is read from `Action.fcurves`. Without `is_action_layered` an action counts as layered when it has no `Action.fcurves`, so a keyed action never reads as empty. `tests/cycles-blender5.test.ts` fails, in CI too, on any `.fcurves` in a Python file under `src`, `poc`, `scripts` or `tests/blender` other than the adapter's `anim_compat.py`; its Blender runs need the production Blender (`tests/blender/anim_compat.py`), and the PoC tests and the contract render also the MakeHuman assets |

## Compatibility results (internal Stage 2 Part II)

Everything below ran on the same 4 vCPU container, CPU only.

**Scene-build cache (identity `researcher-hb04`, 51 objects).** Each version is self-consistent: fresh, cold-cache
and warm-cache builds give the same digest (4.5.17 `6a47972ac24935ea`, 5.0.1 `40cb4f18d8a4b14b`). Between the
versions the digests differ: 46 of 51 objects are identical. The other 5 differ in vertex order or by at most
0.07 mm. A cache built with one version is therefore never served to the other (the version is part of the key).
Build time: 29.3 s (4.5) vs 35.3 s (5.0) fresh; warm hits 0.31 s vs 0.24 s.

**Cycles look references (lookref run `20261206-185145`, 5.0.1, against the reference library recorded with
4.5.17).** Every Cycles metric of S01, S03, S06 and S08 is inside its limit. The largest colour difference is
ΔE 0.15 (S03 reflective objects, limit 2). Luminance differences are ≤ 0.0004 (limit 0.05).

**Decision (Part II).** 5.0.1 passes. It becomes the `generation` role. `production` stays 4.5.17 until a reviewed
re-baseline moves it, because the bit-level Cycles outputs and the scene-build digests differ. 4.5.17 stays installed.

## Production re-baseline on 5.0.1 (2026-12-06)

The owner approved moving production rendering to Blender 5.x. `roles.production` is now 5.0.1.

What changes with the pin:
- Every Cycles cache key, scene-build digest and identity-asset source hash includes the Blender version
  (`identitySourceHash` hashes the production pin). Every Cycles shot and identity asset is therefore rebuilt once;
  nothing made with 4.5.17 is served as a 5.0.1 result.
- `src/engines/character/measurements.json` (standing, seated and reach references per identity) was regenerated
  with 5.0.1: every value is identical to the 4.5.17 one (largest difference 0); only the recorded Blender version
  changed.

**The reference library.** Run `20261206-210449`: all 12 scenes of `testbed-cinematic-reference`, preview quality,
both renderers, the Cycles half on 5.0.1. `reference-library check` against the references recorded with 4.5.17:
**all 12 match**.

| | Largest deviation | Where | Limit |
|---|---|---|---|
| Cycles ΔE | 0.23 | exterior-grade (S10), reflective region | 2 |
| Cycles luminance | 4.0 % (0.0050 → 0.0052) | dof-composition (S07), reflective region, a very dark region | 5 % |
| Three.js ΔE | 0.01 | lab (S01), frame | 2 |
| Three.js luminance | 0.08 % | suit-character (S02), figure | 5 % |

The run was then recorded as the new reference of every scene (`reference-library record`, each entry 1.0.0 →
1.1.0, with a history line), so later checks compare 5.0.1 with 5.0.1. The reference image
`docs/reference-scenes/reference-library.jpg` is from the 4.5.17 run; at these deviations the two are not
distinguishable by eye.

**ARCHIVE 001–003** have no Cycles shots and none of their characters has a cinematic build, so they render
entirely in Three.js: the pin change cannot change their frames. Their specs and deliveries did not change.

**The renderer record on 5.0.1 (Stage III Part VI, global stage 4)** is
[production/RENDERERS.md](production/RENDERERS.md): Cycles 5.0.1 costs the same per frame as 4.5.17 within about 8 %
(§5.2), the scene-build cache works as before (§5.3), the twelve reference scenes still match the library (§4.2), and
three head-luminance parity gaps of `testbed-hybrid-control` came out larger on 5.0.1 (§4.1). The versions draw the helmet
heads the same: converged pictures agree within 1 %, and so do previews on one noise pattern within 2 %. They choose
different patterns by default, and 16 samples leave the head of a single preview frame uncertain by up to a quarter; the
adapter now names the pattern. No limit moved.

## Body generator under both versions

The generator's output is deterministic within a version (`--repeat` rebuilds every benchmark body and compares
the geometry hash: identical for all nine benchmark and control bodies, see
[character-system/BENCHMARK_BODIES.md](character-system/BENCHMARK_BODIES.md)). The generator is pinned to 5.0.1.
The geometry hash covers only the geometry and the rig. The Blender version is recorded next to it and is part of
the cache key.

bench-03 was also built with 4.5.17 (`FAE_BLENDER=…4.5.17… character.ts generate … --no-views`). It passes C1 and C4
with the same measurements, and its bind-pose GLB is identical to the 5.0.1 one (0.0 mm nearest-vertex distance both
ways). The geometry hashes differ (`d4d9d5e9155e8fba` on 4.5.17, `7f9a18d88f8a239e` on 5.0.1): the P0 positions
differ by at most 1.5 × 10⁻⁸ m, and 4 of 40,140 coordinates cross a 0.01 mm rounding step
([character-system/GEOMETRY_AND_TOPOLOGY.md](character-system/GEOMETRY_AND_TOPOLOGY.md#fingerprints)). The body
generator therefore gives the same body on both versions, but its hash is version-specific.
