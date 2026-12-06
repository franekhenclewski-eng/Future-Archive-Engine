# Blender environment

FAE runs Blender headless (`-b --factory-startup`) for two jobs. Each job is a **role** pinned to one exact
version in [config/blender.json](../config/blender.json) (read by `src/engines/cycles/blender-env.ts`).

| Role | Version | Used by | Why this version |
|---|---|---|---|
| `production` | 4.5.17 LTS | Cycles shots, parity, the reference library, identity assets, lookref | every recorded Cycles output, cache key and reference metric was made with it; changing it is a re-baseline |
| `generation` | 5.0.1 | the Stage 2 body generator (`character.ts generate`, [character-system/BLENDER_GENERATION_PIPELINE.md](character-system/BLENDER_GENERATION_PIPELINE.md)) | new work with no recorded outputs to protect; installed and checked in Stage 2 Part II (decision D5) |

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
idempotent path ran: both versions were present and nothing was downloaded. Its download branch has not run end to
end: the installs were made by hand before the script existed, and CI has no Blender.

## Blender 5.0 API changes that affect FAE

| Change in 5.0 | Where FAE meets it | What the code does |
|---|---|---|
| The compositor is a node group (`scene.compositing_node_group`) with a Group Output; `scene.node_tree` is gone | `render_contract.py` (glare/bloom stage of Cycles frames) | `_compositor(scene)` builds the group on 5.x and uses the scene tree on 4.x |
| Glare node: `glare_type`, `quality` and friends are node **inputs**, not properties | same | set as inputs on 5.x, as properties on 4.x |
| `Material.use_nodes` is deprecated (always node-based) | material builders | left as is on 4.5; on 5.0 the deprecation is a warning, not an error |
| Volume rendering changes (5.0 release notes) | atmosphere in Cycles | not re-baselined: production stays on 4.5 |

## Compatibility results (Stage 2 Part II)

Everything below ran on the same 4 vCPU container, CPU only.

**Scene-build cache (identity `researcher-hb04`, 51 objects).** Each version is self-consistent: fresh, cold-cache
and warm-cache builds give the same digest (4.5.17 `6a47972ac24935ea`, 5.0.1 `40cb4f18d8a4b14b`). Between the
versions the digests differ: 46 of 51 objects are identical. The other 5 differ in vertex order or by at most
0.07 mm. A cache built with one version is therefore never served to the other (the version is part of the key).
Build time: 29.3 s (4.5) vs 35.3 s (5.0) fresh; warm hits 0.31 s vs 0.24 s.

**Cycles look references (lookref run `20261206-185145`, 5.0.1, against the reference library recorded with
4.5.17).** Every Cycles metric of S01, S03, S06 and S08 is inside its limit. The largest colour difference is
ΔE 0.15 (S03 reflective objects, limit 2). Luminance differences are ≤ 0.0004 (limit 0.05).

**Decision.** 5.0.1 passes. It becomes the `generation` role. `production` stays 4.5.17 until a reviewed
re-baseline moves it, because the bit-level Cycles outputs and the scene-build digests differ. 4.5.17 stays installed.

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
