# Cross-stage weakness register

Brief §17.2: the weaknesses of FAE as one system, across internal Stage 1 (global stages 1 and 2), internal Stage 2
(global stage 3) and Stage III (global stage 4), each classified, with its evidence and what was decided. Written at
`a776401` (2026-12-18). Rows W1–W16 were found by the Part VI cross-stage plan and are re-checked here at the head;
W17–W33 are new in this review or were handed over by the Part VI packages. The open findings of those packages that are
defects rather than weaknesses of the architecture are listed after the deferred items (CF1–CF16). Evidence labels and
the commands M1–M14 are defined in [README.md](README.md).

## Status words

| Status | Meaning |
|---|---|
| FIXED | fixed at the head; the fix commit and the test that fails on the old code are named |
| PARTIAL | part of it fixed (commit and test named); what remains is named with its owner |
| PLANNED | a named Part VI package fixes it; until it merges the row is open |
| DEFERRED | not done in Part VI on purpose; the DF row below gives the reason, the risk, what it depends on and the remaining work |
| STILL_OPEN | reproduced at the head (by a test, a run or a measured key) and not fixed; owner named |
| NEEDS_REPRODUCTION | found by reading, neither confirmed nor refuted; the row says what would settle it |

Severity: **high** — can make a production use a wrong or stale result, or let a protected gate open; **medium** — can
make a validation result or a diagnostic wrong, or makes a change in one place silently miss another; **low** — costs
maintenance or clarity only.

## Summary

| # | Weakness | Severity | Stages | Status | Owner or decision |
|---|---|---|---|---|---|
| W1 | Run-mode gating written four times | medium | III | FIXED | X7 |
| W2 | `config/engines.json` "disabled" switched one engine of six and ignored the rest | medium | I, III | FIXED | X7 |
| W3 | The production preflight imports the experimental appearance runner | low | II, III | FIXED | X18 (`e28a458`) |
| W4 | `src/pipeline` mixes the production run and validation harnesses; "validation only" is tested by three different word greps | medium | II, III | PARTIAL | X18 (guard, `e28a458`); DF3 (move) |
| W5 | Canonical JSON and content hashing in eight forms | medium | I, II, III | PARTIAL | X8; rest W19 and owners |
| W6 | Three conventions for data-format versions and no registry | low | I, II, III | FIXED | X18 (registry, `e28a458`); X20 (stale doc) |
| W7 | An engine's `contract` version is not tied to its public surface | medium | I, II, III | FIXED | X18 (`e28a458`) |
| W8 | The environment-variable registry lists 15 of the 27 names the code reads | low | I, III | FIXED | X7 (data); X18 (test, `e28a458`); WP11 (registry, `182ba19`) |
| W9 | 23 verdict and severity unions | low | I, II, III | DEFERRED | DF4 |
| W10 | The `character` engine is two systems under one manifest and one version | medium | I, II, III | DEFERRED | DF2 |
| W11 | Engine boundaries stop at the Python files | medium | I, II, III | PARTIAL | X18 (declared and tested, `e28a458`); DF10 (shared package) |
| W12 | Two rules for when a Blender-side result may be reused | high | I, II | FIXED | X9 (generator path); close-out (production path, `9dc75ae`; two runs at once, `f7c0719`) |
| W13 | Character motion in four generations, no path to one | medium | I, II, III | PARTIAL | locomotion 2.0.0 (one plan for root, pelvis and legs, ADR-050); DF1 (upper body, IK, grasp) |
| W14 | Stage III results are outside internal Stage 2's artefact record | low | II, III | DEFERRED | DF5 |
| W15 | Small vector helpers redefined per file | low | II, III | DEFERRED | DF6 |
| W16 | `fae` has two dispatch mechanisms; engine tools have their own entry points | low | I, III | DEFERRED | DF8 |
| W17 | The render and character engines depend on each other | low | I | DEFERRED | DF2 |
| W18 | The stop stages of a run are listed twice | low | III | FIXED | Part VI clean-up (`6bf30c5`) |
| W19 | New content keys do not use the strict canonical encoding ADR-049 prescribes | low | II, III | FIXED | close-out (`35add86` and the character keys with it) |
| W20 | An appearance result is reused whatever its generator script says | high | II | FIXED | close-out (`0d78889`) |
| W21 | The MakeHuman asset files a body is built from are not in the body's key | medium | II | FIXED | close-out (`9dc75ae`) |
| W22 | The MPFB add-on version is recorded but not compared on reuse | low | II | FIXED | close-out (`9dc75ae`) |
| W23 | Caches downstream of a body do not see a body generated again in place | high | I, II | FIXED | close-out (`9dc75ae`) |
| W24 | Character contract keys and shot keys depend on where the output directory is | low | I, II | FIXED | close-out (`9dc75ae`) |
| W25 | The preflight's brief coverage says the character contract does not exist | low | III | FIXED | X17 (`319fdb8`) |
| W26 | The story validator accepts `@prop` targets the runtime cannot resolve | medium | I | STILL_OPEN | story validator owner or runtime prop builders |
| W27 | The QC report names the film by an absolute local path, and delivery compares that path | medium | I, III | FIXED | the Part VI close-out, lane records (`7eeffe6`) |
| W28 | Blender process control residuals after X1 | medium | I, III | FIXED | X19 O1 (`dee8083`, the `kill -9` orphan); close-out (`045700f`, abort signal and build cache) |
| W29 | The reference check skips a region a run lacks; the renderer-compare summary does not escape table cells | low | I | FIXED | the Part VI close-out, lane looks (`bd2e375`) |
| W30 | Documents that contradict the code | low | I, II, III | FIXED | this package; WP11 (merged `2392be8`); the 2026-12-20 corrections |
| W31 | No render-backend interface: orchestration dispatches by backend name | medium | I, III | FIXED | X16 (`c59ebb8`) |
| W32 | Unified character preparation exists but no run calls it | medium | II, III | FIXED | X17 (`319fdb8`) |
| W33 | Render cost and size estimates predate the production Blender and the build cache | low | I, III | PARTIAL | the Part VI close-out, lane looks (`71a906e`, the Blender of each figure); the next Cycles run (the frame and MP4 sizes) |

## Rows

### W1 — Run-mode gating written four times

- **Class:** duplicated functionality; inconsistent interfaces and contracts.
- **Evidence (base of Part VI):** the `modes.ts` of the motion, deformation and character-detail engines were the same
  40 lines with the engine's name changed, and `src/engines/physics/garment/modes.ts` ordered the checks differently and
  returned `solves` where the others returned `runs`; each re-implemented the refusal for ARCHIVE 001–003
  (plan-cross-stage §2, read at `eb2ac9f`).
- **At the head (measured, M6):** one resolver, `src/core/run-mode.ts` (81 lines); the four `modes.ts` are a frozen
  definition plus a call (43, 45, 47 and 58 lines).
- **Status:** FIXED. Fix: X7, commits `da73e6e` and `72a6503` (the definitions frozen), merged in `b7bfbb7`. Test:
  `tests/run-mode.test.ts`, a characterisation table of the four old resolvers (5,832 cases, pinned by sha256) written
  and run on the old code first (`40bde95`), unchanged and green on the new code; the freeze test fails on `da73e6e`.
  Decision record: `docs/production/adr/ADR-048-engine-activation.md`.

### W2 — `config/engines.json` "disabled" switched one engine of six and ignored the rest

- **Class:** incomplete orchestration; inconsistent interfaces and contracts (a configuration silently ignored).
- **Evidence (base):** `isEnabled` in `src/pipeline/engines.ts` had no caller; `disabled` was read only by `offline()`
  (models); five mechanisms switched engines and no place listed them.
- **At the head (read, measured M8):** `isEnabled` is gone; every manifest has an `activation`
  (`src/core/engine.ts`); `checkCompatibility` (`src/core/engine.ts`:154) refuses an id in `disabled` that the file
  cannot switch and names the right switch; `npm run -s fae -- engines` prints each engine's activation and state.
- **Status:** FIXED. Fix: X7 `da73e6e`, merged `b7bfbb7`. Test: `tests/engine-contracts.test.ts` ("a configuration that
  switches an engine the wrong way is refused" fails with that branch removed).
- **Remaining:** nothing open. The rule "a dependency on a disabled engine is refused whatever its `required`" was not
  added: it would refuse the one valid use of the file (models off, while audio and qc depend on models); ADR-048
  records this deviation. Of the three nits of the X7 review, two are fixed: the activation report names the variable
  whose value it refuses (`FAE_GARMENT_PHYSICS`, before "physics"; `tests/engine-contracts.test.ts`), and `fae engines`
  prints DISABLED only for an engine the file can switch (`tests/cli-engines.test.ts`). The third is no defect: a
  definition whose modes omit `disabled` throws "unknown mode" when nothing asks for a mode.

### W3 — The production preflight imports the experimental appearance runner

- **Class:** unnecessary coupling.
- **Evidence (read, measured M2):** `src/pipeline/preflight.ts`:52 imports `makehumanRoot` from
  `src/pipeline/appearance.ts`, whose header (`src/pipeline/appearance.ts`:6) says "Nothing here is reachable from a
  production"; the production closure reaches it (it is not in M2's "not reached" list), and with it the appearance
  runner's imports of the Cycles engine and the character system.
- **Status:** FIXED. X18 `e28a458` (merged `6194be8`): `makehumanRoot` moved to `src/pipeline/makehuman.ts`, which
  the preflight imports (`src/pipeline/preflight.ts`:55); `appearance.ts` re-exports it and is no longer loaded by a
  production, so its header is true again. Test: `tests/architecture-production.test.ts`, "the preflight boundary
  repair holds: the appearance runner is not loaded by a production (W3)" and the negative control "the old preflight
  import (preflight → appearance) fails the harness rule (the W3 repair)"; the X18 review reproduced the failure on a
  copy of the head with the old import (2 tests failed). Re-checked at `7beda4a` by the generated map: `appearance` is
  among the pipeline modules a production does not load ([architecture-map.json](architecture-map.json),
  `production.pipeline`).

### W4 — The production run and validation harnesses side by side in `src/pipeline`

- **Class:** poorly defined responsibilities; systems that technically work but are architecturally suboptimal.
- **Evidence (measured M2):** from the production entry points 43 pipeline modules are reached and 13 are not
  (`appearance-compare`, `bench-meta`, `character-e2e`, `character-production`, `exchange`, `grasp-render`,
  `production-plan`, `reference-library`, `renderer-comparison`, `storyboard-test`, `visual-benchmark`,
  `visual-evidence`, `visual-quality`). Of physics, deformation, motion and character-detail only `manifest.ts` is
  reached: the "validation only" claim holds at the head. It is tested per engine by three different word greps
  (`tests/physics-garment-pipeline.test.ts`, `tests/deformation-engine.test.ts`, `tests/character-detail-boundary.test.ts`),
  not by one closure test.
- **Status:** PARTIAL. The guard: X18 `e28a458` (merged `6194be8`), `tests/architecture-production.test.ts`: one
  production-closure test from `fae` and its command modules (of an engine no production consumes only `manifest.ts`
  may be loaded; one declared, gated `import()`), and a role for every module of `src/pipeline` (run, command or
  harness; a harness loaded by a production fails with the import chain), each with negative controls on synthetic
  trees. The three engine word greps stay beside it (they also pin call counts). Remaining: moving the harnesses out
  of `src/pipeline` is DEFERRED (DF3).

### W5 — Canonical JSON and content hashing in eight forms

- **Class:** duplicated functionality; inconsistent interfaces and contracts.
- **Evidence (base):** three identical `canon` copies (`hashJson`, `profileHash`, `componentHash`), the lenient
  `stableJson` (NaN and Infinity become `null`), the throwing physics `canonicalJson`, and private sha256 helpers.
- **At the head (read, measured M6):** `src/core/canonical.ts` holds `sortedJson`, `stableJson` (lenient, or strict
  with the path of a non-finite value), `sha256Hex` and `hashOf`; the seven listed copies call it.
- **Status:** PARTIAL. Fix: X8 `6deb802`, `5986d84`, review fix `4c1942b`, merged `6b1130f`. Test:
  `tests/canonical.test.ts` (golden vectors from frozen copies of the replaced code; 2 of 13 tests fail with the seven
  edited files put back). Decision record: `docs/production/adr/ADR-049-canonical-hashing.md`.
- **Remaining (read):** `canon` in `src/pipeline/catalogue.ts`:348 (compares two catalogue records, hashes nothing;
  the guard in `tests/canonical.test.ts` fails if it ever hashes); `hash16` in
  `src/engines/character/system/fingerprint.ts`:29 (its own `createHash` over the same `stableJson`); `createHash(` in
  32 files under `src` (M6). Kept apart on purpose (ADR-049): `canon` in `src/lib/media/frames.ts`, `digest` in
  `src/engines/character-detail/timeline.ts`, the Cycles fingerprint. New keys written since: W19.

### W6 — Three conventions for data-format versions and no registry

- **Class:** inconsistent versioning; missing infrastructure.
- **Evidence (measured M4, read):** 35 `fae.<area>.<name>/<n>` ids in TypeScript and 5 in Python, each a private string
  literal; `fae.deformation.c10-measure/1` is written by `src/engines/deformation/blender/rig_tool.py`:143 and named by
  no TypeScript file; two motion-track formats (`fae.motion.track/1` in `src/engines/motion/track.ts`:14 and
  `fae.deformation.motion-track/2` in `src/cli/deformation.ts`:518); numeric `schema: 2`
  (`src/engines/character/identity.ts`:42); `schemaVersion` in the spec (`src/core/schema.ts`:405); SemVer for the
  scene contract (`src/core/scene-contract.ts`:18). `docs/deformation/CACHE.md`:94 still names manifest contract
  `1.1.0`; the manifest says `1.4.0` (`src/engines/deformation/manifest.ts`:9).
- **Status:** FIXED. The registry: X18 `e28a458` (merged `6194be8`), [data-formats.json](data-formats.json) (every
  `fae.*/<n>` id with its kind, owner, constant, writers and readers; the numeric, `schemaVersion` and SemVer
  conventions as rows of their own) and `tests/data-formats.test.ts` (an id no row registers fails with where it is
  named; an id a Python file writes needs a TypeScript reader that names it, or a reason). The stale line: X20 —
  `docs/deformation/CACHE.md` no longer repeats the contract value in its "Also not hashed" table and points to the
  version table, which said `1.4.0` as the manifest did then and is kept equal to it (`2.0.0` since skinning 2.0.0). The three conventions stay: one naming scheme is not worth a
  migration of stored formats (plan-cross-stage §6); the registry is the overview that was missing.

### W7 — An engine's `contract` version is not tied to its public surface

- **Class:** inconsistent versioning; missing infrastructure.
- **Evidence (measured M3):** `tests/engine-contracts.test.ts` tests range arithmetic and the shipped set; nothing fails
  when a name leaves an engine's entry. Surfaces: character-detail 714 names through 21 `export *` lines, motion 377
  through 18, physics 306, deformation 229; any inner file that gains an export changes those surfaces.
- **Status:** FIXED. X18 `e28a458` (merged `6194be8`): `tests/engine-surface.test.ts` with the fixture
  `tests/fixtures/engine-surface.json` (the names each engine's public entries export, read with the TypeScript
  compiler API): a removed name needs a major contract bump, an added one a minor; a contract that differs from the
  fixture fails until the fixture is updated. Negative control: "a removed or added name without a bump fails; with
  the right bump it fails only until the fixture is updated".

### W8 — The environment-variable registry lists 15 of the 27 names the code reads

- **Class:** inconsistent interfaces and contracts (configuration); missing infrastructure.
- **Evidence (measured M7):** `ENV_VARS` (`src/core/config.ts`:143) registers 15 names; 27 are read. Not registered:
  the four run-mode switches `FAE_DEFORMATION`, `FAE_MOTION`, `FAE_CHARACTER_DETAIL`, `FAE_GARMENT_PHYSICS`; the cache
  and asset locations `FAE_BUILD_CACHE`, `FAE_PHYSICS_CACHE`, `FAE_MAKEHUMAN_DIR`; and five that a tool sets for a
  Blender child or a diagnostic (`FAE_POSE_FILE`, `FAE_PARITY_PASSES`, `FAE_CYCLES_SPEC_MATERIALS`, `FAE_CHAR_ITER`,
  `FAE_GEN_EXPERIMENT`).
- **Status:** FIXED (2026-12-20; until then PARTIAL, as written below). X7 (`da73e6e`) wrote the four run-mode names
  into the manifests' `activation.env`, tested against each definition in `tests/engine-contracts.test.ts`. X18
  `e28a458` (merged `6194be8`) added the code-to-registry test, `tests/env-registry.test.ts`: every `FAE_*` read in
  TypeScript or Python is in `ENV_VARS` or in a table with its reason (pending registration by WP11, set by FAE or CI,
  registered and unread); it also found `FAE_REPOSITORY_PRIVATE`, read and not in this row's list. Remaining at the
  time: the registry entries themselves, WP11 (it owns `ENV_VARS`; each registration removes its pending row in the same
  change). WP11 registers the seven names (`FAE_BUILD_CACHE`, `FAE_PHYSICS_CACHE`, `FAE_MAKEHUMAN_DIR` and the four
  run-mode names) and empties `PENDING_REGISTRATION`; the status word is changed when its commit is on the integration
  branch (its close-out).
- **Closed (2026-12-20, measured):** WP11 `182ba19`, merged into the integration branch in `2392be8`, registered the
  seven names in `ENV_VARS`, `.env.example` and `docs/CONFIGURATION.md` and emptied `PENDING_REGISTRATION`. At
  `38e98d1`, the scanner of `tests/env-registry.test.ts` (`envUses` over `src`, TypeScript and Python) finds 27 `FAE_*`
  names read. `ENV_VARS` has 22 names: 21 of them are read, and `FAE_TTS_APPROVED` is registered and unread
  (`REGISTERED_UNREAD`, with its reason). The six other names read are set by FAE or by hand (`SET_BY_FAE`:
  `FAE_POSE_FILE`, `FAE_PARITY_PASSES`, `FAE_CYCLES_SPEC_MATERIALS`, `FAE_CHAR_ITER`, `FAE_GEN_EXPERIMENT`,
  `FAE_REPOSITORY_PRIVATE`), and `docs/CONFIGURATION.md` lists each. `envProblems` reports nothing; given the 15 names
  of `ENV_VARS` at `182ba19^`, it reports the seven as read and not registered, so the test fails on the old registry.
  `tests/env-registry.test.ts` passes (8 tests).

### W9 — 23 verdict and severity unions

- **Class:** inconsistent diagnostics.
- **Evidence (measured M11):** 23 distinct quoted unions that start with a pass, fail, warn, error or info word in
  `src` (for example `'error' | 'warn' | 'info'` beside `'error' | 'warning' | 'info'`, `'pass' | 'fail' | 'skipped'`
  beside `'PASS' | 'FAIL'`).
- **Status:** DEFERRED (DF4).

### W10 — The `character` engine is two systems under one manifest and one version

- **Class:** poorly defined responsibilities; unnecessary coupling; inefficient data flows (a rebuild); inconsistent
  versioning (one version for two systems); systems that technically work but are architecturally suboptimal.
- **Evidence (measured M1, M2; read):** `src/engines/character/runtime` (15 files, 3,921 lines, in the browser bundle)
  and `src/engines/character/system` (27 files, 7,606 lines, Node only, internal Stage 2) share version 2.8.1
  (`src/engines/character/manifest.ts`:8). The motion engine's `cupScenarioKey` hashes that version
  (`src/engines/motion/fingerprint.ts`:53), so a fix in the internal Stage 1 rig re-keys Stage III validation tracks.
  The production closure reaches all 27 system files through the engine's one entry. The runtime bundle's source hash
  covers the whole `src/engines/character` folder, Python included (`src/engines/render/host/runtime-build.ts`:18), so
  an internal Stage 2 edit rebuilds the runtime bundle (the bundle hash, which keys shots, stays the same).
- **Status:** DEFERRED (DF2).

### W11 — Engine boundaries stop at the Python files

- **Class:** inconsistent interfaces and contracts; missing infrastructure (no test at the seam).
- **Evidence (measured M9, read):** Python adds engine edges the manifests do not declare: deformation → character
  (`src/engines/deformation/blender/rig_tool.py`:32) while `src/engines/deformation/manifest.ts`:15 declares
  `dependsOn: {}` and `docs/ARCHITECTURE.md`:222 says the engine "depends on no other engine"; physics → character and
  cycles (`src/engines/physics/blender/export_dressed.py`:26-27); character → cycles (`body_gen.py`:51 and three more
  files) while Cycles depends on character in TypeScript (`src/engines/cycles/manifest.ts`:15-17): a cycle across the
  two languages; character-detail → character (`head_export.py`:61-62).
  In TypeScript the declarations and the imports also differ the other way: motion declares deformation
  (`src/engines/motion/manifest.ts`:15-19) and imports nothing of it (measured, M2: no motion → deformation edge).
- **Status:** PARTIAL. Declared and tested: X18 `e28a458` (merged `6194be8`), `PYTHON_EDGES` in
  `tests/architecture-production.test.ts` (six edges, each with its modules and why: two more than this row found,
  character-detail → character generation and deformation → cycles); an undeclared edge, by `sys.path` or by import,
  fails. The cross-language cycle (Cycles depends on character in TypeScript, character generation on Cycles in
  Python) is declared, not removed. Remaining: a shared Python package is DEFERRED (DF10); the stale sentence of
  `docs/ARCHITECTURE.md`:222 is WP11's (W30).

### W12 — Two rules for when a Blender-side result may be reused

- **Class:** inconsistent versioning; weak error handling and recovery; incomplete orchestration (the production
  path does not apply the generator's reuse rule).
- **Evidence (base):** Cycles frames are keyed by the hash of the adapter's Python sources; a generated body was reused
  when the request hash, the provider's hand-written version and the Blender version matched, so an edit of
  `body_gen.py` or of `mh.py` without a version bump reused the old body.
- **Status:** FIXED. On the generator path by X9 `5e8e092` (with `9d10ab0`, `7dea71c`), merged `bb5e975`: a
  `source.key` (the provider script, the modules it imports and their data) beside `result.json`; reuse needs an
  equal key. Test: `tests/body-generation-reuse.test.ts` (11 of 15 fail on the extracted old rule, 13 of 15 on the
  base); reproduced with a real Blender generation before and after (X9 record).
- **The production path** was open until the close-out: `ensureGeneratedBodies` used any body whose `body.blend` and
  `report.json` existed, whatever `source.key` said. `9dc75ae`: `inspectGeneratedBody` (`src/pipeline/generated-bodies.ts`)
  applies the generator's own rule (`bodyReuseRefusal`) and generates nothing, so a body made from other sources, by
  another Blender or by an unfinished generation is generated again, and the log and the preflight say why. Test:
  `tests/generated-body-reuse.test.ts`, "a production uses a body only by the generator's own reuse rule (W12)" (on the
  code before it: "used although the generator has other sources now: expected 'ready' to be 'to-generate'"). Two runs that
  need the same body at once (two films that share a character, or a film and `character generate`) wrote into one
  directory, and one of them failed; `f7c0719`: the decision and the generation hold the directory's lock, so one generates and the
  other waits and uses it, and cancelling the one that waits ends the wait. Test: the same file, "two runs that need the
  same body" (on the code before it: "body generation failed (exit 0): FAE_WRITTEN"). Related rows: W20–W23.

### W13 — Character motion in four generations, no path to one

- **Class:** fragmented implementations; technical debt that limits future development; systems that technically work
  but are architecturally suboptimal.
- **Evidence (read at the time; the first file is removed since):** locomotion in the character engine's own `locomotion.ts` (Three.js
  and footstep audio), `src/engines/cycles/blender/locomotion.py` and `src/engines/cycles/blender/acting.py` (Cycles
  production shots, 1,032 lines together), `src/engines/motion/locomotion.ts` (validation); IK in
  `src/engines/character/runtime/ik.ts` and `src/engines/motion/ik.ts`; grasp in
  `src/engines/character/runtime/grip-fit.ts`, `src/engines/cycles/blender/grip.py`,
  `src/engines/character/system/grasp.ts`, `src/engines/motion/grasp.ts`; foot contact in
  the character engine's `foot-contact.ts` (removed since), `src/engines/physics/foot-contact.ts`,
  `src/engines/motion/stance.ts`. The Part 3 audit's finding 1 ("two animation systems") was open and wider.
- **Closed by locomotion 2.0.0** ([ADR-050](../production/adr/ADR-050-locomotion-plan.md)): the root, the footprints, the
  pelvis and the legs have one source, the plan (`src/engines/character/gait/`), for both renderers, the footsteps, the
  camera tracks, continuity, the validator and QC. The gait parameters exist once (`gait/params.ts`; the motion engine
  re-exports them), and production QC and motion QC measure feet with the same primitives (`contact-metrics.ts`).
- **Remaining:** the upper body has two acting libraries (`runtime/clips.ts`, `acting.py`), and IK and grasp still exist
  per engine (DF1). The legacy walk is removed since
  2026-12-23 (ADR-050, decision 26).
- **Status:** PARTIAL (DF1 for the rest).

### W14 — Stage III results are outside internal Stage 2's artefact record

- **Class:** missing abstractions or integration layers; fragmented implementations.
- **Evidence (measured M13):** the artefact index (`src/core/generation/artifact-index.ts`) is written by
  `src/pipeline/appearance.ts`, `src/pipeline/artifact-index.ts` and `src/pipeline/body-generation.ts` only; physics,
  deformation, motion and character-detail keep their own fingerprints and stores (`output/_physics`, `_deformation`,
  `_motion`, `_detail`).
- **Status:** DEFERRED (DF5).

### W15 — Small vector helpers redefined per file

- **Class:** duplicated functionality.
- **Evidence (measured M6):** `cross` 15 top-level definitions (19 at any indentation), `dot` 13 (17), `clamp` 4 (5),
  `lerp` 5 (6). The exact duplicates were already merged (`tests/shared-helpers.test.ts`).
- **Status:** DEFERRED (DF6).

### W16 — `fae` has two dispatch mechanisms; engine tools have their own entry points

- **Class:** fragmented implementations; technical debt that limits future development.
- **Evidence (measured M12):** 13 command modules in `src/cli/commands` beside 20 inline `case` branches in a 498-line
  `src/cli/main.ts`; four engine CLIs with their own npm scripts (`physics`, `deformation`, `motion`, `detail`); 31
  files in `src/cli`, most of them tools started with `npx tsx`.
- **Status:** DEFERRED (DF8).

### W17 — The render and character engines depend on each other (new)

- **Class:** unnecessary coupling; poorly defined responsibilities; systems that technically work but are
  architecturally suboptimal.
- **Evidence (measured M2, read):** render → character 4 value and 3 type-only imports, character → render 4 and 2.
  The render runtime builds characters from the character runtime (`src/engines/render/runtime/main.ts`:22-23); the
  character runtime draws with the render runtime's helpers (`src/engines/character/runtime/character.ts`:15-19); both
  manifests declare the other (`src/engines/render/manifest.ts`:14-15, `src/engines/character/manifest.ts`:14-15).
  `tests/architecture.test.ts`:114 forbids import cycles between files, not between engines, so this passes.
- **Judgement:** harmless at run time (both halves are one browser bundle), but the two engines cannot be versioned,
  tested or replaced apart, and "character" holds both the rig of the renderer and the internal Stage 2 system (W10).
- **Status:** DEFERRED, with DF2 (the split of the character engine decides where the rig belongs).

### W18 — The stop stages of a run are listed twice (handed over by the pull-request-7 sync)

- **Class:** duplicated functionality.
- **Evidence (read):** `STOPS_BY_RENDER` in `src/pipeline/stages/prepare.ts`:21 repeats `STOP_STAGES` of
  `src/pipeline/lifecycle.ts`:342; since the runner rejects any other `--stop-after` first
  (`src/pipeline/runner.ts`:138), the copy only catches `--shot` without a stop.
- **Status:** FIXED in `6bf30c5` (Part VI clean-up): `prepare.ts` asks `canStopAfter` of `lifecycle.ts`, and the copy is
  gone; `tests/pipeline-shot-selection.test.ts` covers the refusal of `--shot` with no stop. It was open at `7beda4a`
  (`git grep -n STOPS_BY_RENDER src/pipeline` found the copy at `src/pipeline/stages/prepare.ts`:21 and its one use at
  :28), and X17 merged (`a9322ab`) without it: it was outside X17's plan.

### W19 — New content keys do not use the strict canonical encoding (handed over by the A1 and A2 integrations)

- **Class:** inconsistent interfaces and contracts.
- **Evidence (read):** ADR-049 prescribes `hashOf('stable-strict', …)` for a new key. Written since: `sceneKey` and
  `planKey` use `hashJson` (`src/pipeline/production-plan.ts`:375, :788; X5); `characterContractKey` and
  `rigRequirementHash` use the lenient `hash16` (`src/engines/character/production-contract.ts`:112, :120; X2);
  `readRigSource` (`src/pipeline/character-production.ts`:118, X2) and `generatorSourceKey`
  (`src/pipeline/body-generation.ts`:126, X9) call `createHash` directly.
- **Status:** FIXED. `35add86`: `sceneKey` and `planKey` use `hashOf('stable-strict', …)`; the character keys
  (`characterContractKey`, `rigRequirementHash`) were moved with the locomotion join, whose files they are in. The two
  encodings give the same bytes for finite JSON without integer-like keys, so no key of a tracked spec changed (measured: the
  plan and scene keys of the 13 specs before and after); the earlier note that the change was no longer free was wrong.
  `readRigSource` and `generatorSourceKey` hash the bytes of files, not JSON, so ADR-049's encoding does not apply to them
  (stated there now). Test: `tests/architecture-production.test.ts` lists the modules whose recorded keys are lenient and
  fails on any other module that uses a lenient encoding (on the code before it, it names
  `src/pipeline/production-plan.ts`).

### W20 — An appearance result is reused whatever its generator script says (handed over by X9)

- **Class:** inconsistent versioning; weak error handling and recovery (same shape as W12).
- **Evidence (read):** `reusableAppearance` (`src/pipeline/appearance.ts`:159-171) compares the request hash,
  `APPEARANCE_VERSION`, the Blender version and the asset-files key; `appearance_gen.py` and the modules it imports
  (`body_gen`, `vertex_labels`, `identity_asset`) are not an input.
- **Status:** FIXED in `0d78889`: the key of `appearance_gen.py` and the modules it imports (`generatorSourceKey`) is written
  beside the result as `source.key` and compared. Test: `tests/appearance-cache.test.ts` (on the code before it: "reused
  although the generator has other sources now: expected true to be false").

### W21 — The MakeHuman asset files a body is built from are not in the body's key (handed over by X9)

- **Class:** inconsistent versioning.
- **Evidence (read):** the body's reuse decision (W12) covers the request, the versions and the generator sources;
  the MakeHuman files `body_gen.py` reads are not part of it, while the Cycles key has its asset pins and the
  appearance key its asset-files key.
- **Status:** FIXED in `9dc75ae`: `assets.key` beside `result.json` holds the hash of the files the request reads
  (`bodyAssetsKey`, `src/engines/character/system/generation-inputs.ts`), and reuse needs an equal key. A file that is not
  installed counts with its pin, so a checkout without the assets has the same key. Test:
  `tests/generated-body-reuse.test.ts`, "a MakeHuman file changed at the same path: generated again; a file the request does
  not name: reused" (fails on the code before it).

### W22 — The MPFB add-on version is recorded but not compared on reuse (handed over by X9)

- **Class:** inconsistent versioning.
- **Evidence (read):** the comparison provider records `mpfbVersion` in its result; the add-on is installed outside the
  repository (`scripts/setup-mpfb.sh`) and its version is not part of the reuse decision. MPFB is a comparison
  provider, never a production one.
- **Status:** FIXED in `9dc75ae`: the version in the installed add-on's manifest is part of the same `assets.key`. Test:
  `tests/generated-body-reuse.test.ts`, "another version of the MPFB add-on: the comparison provider generates again" (on
  the code before it: "reused although another add-on version is installed").

### W23 — Caches downstream of a body do not see a body generated again in place (handed over by X9)

- **Class:** inconsistent versioning.
- **Evidence (measured in the X9 review, key level, no render):** one comment line in `body_gen.py` moves the body
  source key while both identity-asset names of `testbed-generated-body`, the generated records, `cyclesSourceHash`,
  the identity source hash and every `visualShotKey` stay the same: the identity assets, the Blender build cache and
  the shot caches are keyed by the request hash, not by the body's geometry.
- **Status:** FIXED in `9dc75ae`. The drawn character names its generator with the keys of its sources and assets
  (`mh-skeletal@1.5.0+<source key>.<assets key>`, `withGeneratedBody`), so the identity hash, and with it the identity
  model, the Blender build cache, the Cycles frames, the contract key and the shot key, follow them. The shot keys of
  `testbed-generated-body` S02 and S03 moved once; without the two keys every shot key is the one before. The rule that a
  geometry change needs a new provider version is no longer needed. Test: `tests/generated-body-reuse.test.ts`, "a body made
  from other assets moves the identity, the identity model and the shot (W23)" (fails on the code before it).

### W24 — Character contract keys and shot keys depend on where the output directory is (handed over by X2)

- **Class:** inconsistent interfaces and contracts.
- **Evidence (read; measured in the X2 record):** `withGeneratedBody` names `body.blend` relative to the checkout only
  when the output directory is inside it, absolutely otherwise (`src/engines/character/cast.ts`:42-48); the identity
  hash, so `characterContractKey` and `visualShotKey`, includes that path. Two runs with `FAE_OUTPUT_DIR` in two
  places outside the checkout get different keys for the same body.
- **Status:** FIXED in `9dc75ae`: the drawn character names `body.blend` as `output/_characters/…` wherever `FAE_OUTPUT_DIR` puts
  the output directory, and `builder.py` (`run_path`) finds it there. Keys do not depend on a location. Only runs with
  `FAE_OUTPUT_DIR` outside the checkout got other keys by this part. Tests: `tests/generated-body-reuse.test.ts`, "nothing in
  it, and no key made from it, depends on where the output directory is (W24)" and "finds the body a record names under
  output/ in the run's output directory (W24)" (both fail on the code before it).

### W25 — The preflight's brief coverage says the character contract does not exist (handed over by X2)

- **Class:** inconsistent diagnostics.
- **Evidence (read):** `BRIEF_COVERAGE` (`src/pipeline/preflight.ts`:118-124): "the character contract … does not
  exist yet: not checked, not passed"; X2 added it (`src/pipeline/character-production.ts`), not yet wired (W32).
- **Status:** FIXED. X17 `319fdb8` (merged `a9322ab`): the brief coverage item "character configurations" names the
  checks `characters.bodies`, `characters.identities`, `characters.contract` and `characters.detail`
  (`src/pipeline/preflight.ts`:125-128), and the preflight runs the contract over every cast member. Test:
  `tests/preflight.test.ts`, "the brief's character configurations are checked by the contract, not left open".

### W26 — The story validator accepts `@prop` targets the runtime cannot resolve (handed over by X11)

- **Class:** inconsistent interfaces and contracts (validator and renderer disagree, which CLAUDE.md forbids).
- **Evidence (read; reproduced by a real look-dev run in the X11 package, no committed failing test):**
  `src/engines/story/validate.ts`:33 lists named targets for `unit7` only and falls back to `['']` for every other
  prop (`src/engines/story/validate.ts`:133), so `@<propId>` passes validation for every prop, while the runtime
  registers named targets only in the unit7 and note builders.
- **Status:** STILL_OPEN. Owner: the story validator or the runtime prop builders (the latter under the bundle gate);
  a failing test comes first. Until then specs use coordinates.

### W27 — The QC report names the film by an absolute local path (handed over by Q1)

- **Class:** inconsistent interfaces and contracts.
- **Evidence (reproduced by Q1's rehearsal run: its `qc/report.json` `file` is the worktree's absolute path; read):**
  the QC report records `file` (`src/engines/qc/report.ts`:28) as the local absolute path; delivery compares
  `path.resolve(qc.file)` with the recorded film (`src/pipeline/deliver.ts`:151). A report made in one checkout does
  not match the same film in another (read, not run); the recorded film path is relative.
- **Status:** FIXED on 2026-12-22 (`7eeffe6`). It was handed to WP9 / WP10, which merged (`95670ca`, `e6789af`) without
  it, and the X19 follow-up O4 (`cf16d83`) had changed only the copies a catalogue version and a delivery package hold.
  `summarize` (`src/engines/qc/report.ts`) now names the film as records do (`recordedPath`), delivery reads that path
  back in the checkout it runs in, and an older report's absolute path still reads as it is. Since `790a9e4` no text of
  the report names a local directory (`withoutLocalPathsIn`): the package of a moved production still named the old
  checkout in the continuity data and in a check's detail, which its README and manifest quote. Regression test:
  `tests/deliver.test.ts` "delivers a film whose checkout and output directory moved after its run", which fails on the
  code before.

### W28 — Blender process control residuals after X1 (handed over by X1)

- **Class:** weak error handling and recovery.
- **Evidence (read; X1 record, residuals 1, 3, 4 and 5):** the Blender runs before a shot's render (generated
  bodies, identity assets: `prepareIdentityModels` in `src/pipeline/identity-models.ts`) take no abort signal; a
  `kill -9` of the run would orphan its Blender (no exit handler runs); SIGTERM during a build-cache write leaves a
  `tmp*.blend` in the build cache; Cycles shots cached before X1 keep `meshes: 0` in their state until re-rendered.
  None of the four was run: X1 read them from the code and left run R2's `kill -9` step to X19. X19's run R2
  reproduced the orphan (its Cycles Blender lived 7–10 s after the kill, re-parented to pid 1, and wrote one unrecorded
  frame); the X19 follow-up O1 starts Blender through `setpriv --pdeathsig KILL` in `runBlender`, so on Linux it ends
  with its runner ([KNOWN_LIMITATIONS.md](../KNOWN_LIMITATIONS.md), "Blender processes").
- **Status:** FIXED. The `kill -9` orphan by the X19 follow-up O1 (`dee8083`; its case in `tests/cycles-abort.test.ts`
  fails on the code before it), its race (a runner killed before the signal is set) and the one start it did not cover
  (`src/cli/detail.ts`) by the close-out (`79b9aa7`, the same test file); a system without `setpriv` stays in
  KNOWN_LIMITATIONS.md. The others by the
  close-out, `045700f`: the render stage hands the run's signal to the character preparation, which stops the Blender of a
  body generation and of an identity model build and throws the abort reason; a build-cache file being written carries its
  process id, and the next write removes those of ended processes. Tests: `tests/generated-body-reuse.test.ts`, "an abort
  stops what runs before the shots (W28)" (both cases end 'finished' on the code before it) and "a build stopped while it
  writes to the cache leaves a file the next write removes; one being written now stays (W28)". The `meshes: 0` state of
  shots cached before X1 cannot be reused: `render_contract.py` changed after X1 (`f903f9d`), so their key
  (`cyclesSourceHash`) is another one and they are rendered again *(read)*.

### W29 — Reference check and renderer-compare summary gaps (handed over by X3)

- **Class:** inconsistent diagnostics.
- **Evidence (read):** the reference-library check skips a region that the recorded reference has and a run lacks
  (`src/cli/reference-library.ts`, pre-existing), which is a pass without a measurement; the renderer-compare
  `summary.md` writes tool error text into table cells without escaping, so a `|` would split a row.
- **Status:** FIXED (`bd2e375`). Reproduced: a run without the `frame` region gave 14 rows and no failure, a run without
  any region printed "no reference" and exited 0, and a detail with a `|` and a line break split its row. A region or a
  renderer the run lacks is now a deviation "not measured" (exit 1 of the check, "incomplete" in the suite, its
  properties `not-run`), a run that holds no scene of the library is refused, and the summary escapes its cells. Tests:
  `tests/reference-library.test.ts`, `tests/renderer-comparison.test.ts`. The X3 review's third note is not a weakness:
  only parity's `total` pair decides parity's exit, by its documented rule (CF16).

### W30 — Documents that contradict the code

- **Class:** technical debt that limits future development; inconsistent diagnostics (for an operator).
- **Fixed in this package:** `docs/character-system/BLENDER_GENERATION_PIPELINE.md` "Versions" named the default
  provider `mh-skeletal@1.2.0`; the code is 1.5.0 (`src/engines/character/system/generation.ts`:40,
  `body_gen.py`:55). Now 1.5.0, with the provider history 1.3.0–1.5.0; test `tests/generation-docs.test.ts` (fails on
  the old text).
- **Remaining, with owners (read):** none of the documents listed at `7beda4a`; see "Fixed since". Dated records that
  name an older generator (for example "Status (Part II, 2026-12-06)" in `docs/character-system/README.md`, the
  changelog of `docs/engines/character.md`) are history and stay.
- **Fixed since:** `docs/deformation/CACHE.md` named contract `1.1.0` (W6): X20 removed the repeated value, the version
  table names `1.4.0`; the header of `src/pipeline/appearance.ts`:6 ("Nothing here is reachable from a production") is
  true again since X18's repair (W3). The `docs/README.md` ADR register (ADR-035–040, 043 and 044 written but listed
  as reserved; 045 and 047–049 written and not listed) lists ADR-034 to ADR-049 as written since `ff868c4`.
  The documentation package WP11 (Stage III Part VI, global stage 4) corrected the rest:
  - `docs/ARCHITECTURE.md`, "Disabling an engine" (lines 78-79 at `7beda4a`: only optional engines, "currently
    `models`", can be disabled in `config/engines.json`; at the head six manifests are optional and `disabled` is
    handled per activation since X7, ADR-048) now says how each engine is switched by its activation (`always`,
    `engines-config`, `render-config`, `run-mode`). The sentence before it
    ("Every production runs it in its `validate` stage") is right and stays: `validateStage`
    (`src/pipeline/stages/prepare.ts`:35) calls `assertEnginesCompatible()` (`src/pipeline/stages/prepare.ts`:44) and
    the runner runs it as the `validate` stage (`src/pipeline/runner.ts`:534); the preflight checks compatibility
    again.
  - The deformation paragraph of `docs/ARCHITECTURE.md` (line 222 at `7beda4a`; W11) says the engine depends on no
    other engine in TypeScript and names the two Python edges `PYTHON_EDGES` declares.
  - `docs/production/BLENDER_VALIDATION.md` records the `delete_verts` fix `7079ba7` as integrated.
  - The header comment of `src/engines/character/system/generation.ts` names `mh-skeletal@1.5.0` (it named
    `mh-skeletal@1.1.1`; `docs/deformation/AUDIT.md` item 12).
  - `docs/motion/README.md` says `PRODUCTION_STAGES_USE_MOTION` reads the manifest's `activation.production`
    (`src/engines/motion/modes.ts`:26).
  - `docs/character-system/DETERMINISM_AND_RECOVERY.md` names the provider `mh-skeletal@1.5.0` (it named 1.3.0).
- **Found after WP11, corrected on 2026-12-20** (commit "Docs: stale statements left after the WP11 package"):
  - `docs/engines/character.md` said `./system/*` is "used by `src/cli/character.ts` only; no production reads it
    yet", as did the comment of `src/engines/character/index.ts` and the `outputs` text of the character manifest. A
    production run reaches it through `cast.ts` and `look-approval.ts` (`castCharacter`, `castBodyIssues`,
    `castAppearanceIssues`, `lookApprovalKey`), called by the story validator (`src/engines/story/validate.ts`),
    `src/pipeline/character-production.ts` and the `castCharacter` callers, for a cast member with `body` or
    `appearance`; `src/pipeline/body-generation.ts` imports it directly and judges a generated body with the system's
    C1, C4 and C10 checks; and, with `FAE_CHARACTER_DETAIL=validation`, the QC stage reaches it through the
    character-detail engine that `src/pipeline/character-plan.ts` loads (its one gated `import()`). The document now
    lists every importer and says when a run calls it (the gated route and the direct import of `body-generation.ts`
    were added by the commit "Docs: review fixes for the WP11 leftovers", after a review of the first one).
  - The "Disable" row of `docs/DEVELOPMENT.md` ("Optional engines only: add the id to `config/engines.json` →
    `disabled`") predated ADR-048: `checkCompatibility` (`src/core/engine.ts`) refuses an id in `disabled` whose
    activation is not `engines-config`, which leaves `models` alone. The row now gives the switch of each activation
    and the run-mode rules of `resolveRunMode` (`src/core/run-mode.ts`).
  - The narration row of `docs/TECH_STACK.md` said external TTS providers "refuse to run without explicit approval",
    as if approval made them run. `externalProvider` (`src/engines/audio/tts/provider.ts`) always throws and
    `available()` is false, and no code reads `FAE_TTS_APPROVED` (`REGISTERED_UNREAD` in
    `tests/env-registry.test.ts`).
- **Status:** FIXED (2026-12-20; until then PARTIAL). Fix: this package (the generation pipeline document,
  `tests/generation-docs.test.ts`); WP11 `0ccef77` (the header of `generation.ts`), `3706605` (`docs/ARCHITECTURE.md`
  twice, `docs/production/BLENDER_VALIDATION.md`), `6cf71a7` (`docs/motion/README.md`,
  `docs/character-system/DETERMINISM_AND_RECOVERY.md`) and `b921b3c` (review fixes), merged into the integration
  branch in `2392be8`; the three corrections above. Each line listed under "Fixed since" was re-read at `38e98d1`
  against the code it names. Tests: `tests/generation-docs.test.ts` (fails on the old text of the generation pipeline
  document) and the W30 check of `tests/architecture-reviews.test.ts`; the other corrections are text that no test
  pins. A document found later that contradicts the code reopens this row (PARTIAL) with its owner.

### W31 — No render-backend interface (orchestration dispatches by backend name)

- **Class:** missing abstractions or integration layers; inconsistent interfaces and contracts.
- **Evidence (measured M13):** `'cycles'` is named 19 times in orchestration (`src/pipeline/backends.ts` 7,
  `src/pipeline/jobs.ts` 4, `src/pipeline/shot-render.ts` 5, `src/pipeline/stages/render.ts` 2,
  `src/pipeline/stages/register.ts` 1); a third backend would edit each.
- **Status:** FIXED. X16 (implementation `3eb2a22`…`1b5e066`, review fixes to `cd15112`, merged `c59ebb8`;
  ADR-046): `src/pipeline/render-backends/` (`RenderBackend`, `ShotRenderRequest`, capabilities, the registry
  `RENDER_BACKENDS`); the render stage, the job planner, the shot renderer and the backend QC ask the registry. Test:
  `tests/render-backends.test.ts`, among them "a third name in the closed enums type-checks in the job planner, the
  shot renderer, the scheduler and the registry unedited" and a stub backend run through the real render stage. What
  a third backend still needs elsewhere is listed in ADR-046.

### W32 — Unified character preparation exists but no run calls it

- **Class:** incomplete orchestration; missing abstractions or integration layers.
- **Evidence (measured M2):** `src/pipeline/character-production.ts` (X2: `inspectCharacters`, `prepareCharacters`, the
  contract `fae.character.production/1`) is in M2's "not reached" list; the render stage still prepares characters
  its own way.
- **Status:** FIXED. X17 `319fdb8` (merged `a9322ab`): the render stage makes one `prepareCharacters(...)` call per
  run and records it as `characters.json`; the QC stage reads that preparation and never prepares again. Test:
  `tests/render-stage.test.ts`, "prepares the characters in one call, with the plan, the shots of the run and the
  registry; records it in the run". The generated map shows `character-production` among the modules a production
  loads ([architecture-map.json](architecture-map.json), `production.pipeline`).

### W33 — Render cost and size estimates predate the production Blender and the build cache (new)

- **Class:** inconsistent versioning; inconsistent diagnostics.
- **Evidence (read):** `config/render-benchmarks.json` was measured on 2026-12-04 with Blender 4.5.17; its Cycles row
  (4.71 s per frame, about 50 s of build per character, frame sizes) was not measured again after the production role
  moved to Blender 5.0.1 on 2026-12-06 (`config/blender.json`, `docs/BLENDER_ENVIRONMENT.md`) and after the scene-build
  cache (`docs/PERFORMANCE.md`, "Scene-build cache"). The preflight, the admission and disk budget, and the render stage
  read these numbers through `src/pipeline/estimate.ts`:56; the file records the Blender version in a free-text
  `machine` field that nothing compares.
- **Judgement:** an estimate, not a gate on correctness; a wrong number makes the preflight's time and the admission's
  disk figures wrong in proportion.
- **Status:** PARTIAL. The inconsistency is fixed (`71a906e`): every Cycles row names the Blender its times and its
  sizes were measured on (`blender: { times, sizes }`, required), `estimate.ts` compares both with the production role
  and adds "measured on Blender …; production runs on …" to the estimate's assumptions. The times are from 5.0.1 since
  X19 (`b414d95`). Test: `tests/estimate-disk.test.ts`. Remaining: the frame and MP4 sizes are still the 4.5.17 figures,
  marked as such. Owner: the next Cycles run (X19's run R2 again), which measures them.

## The fifteen classes of §17.2

| Class (brief §17.2) | Rows | Examined, where nothing new was found |
|---|---|---|
| Duplicated functionality | W1, W5, W15, W18 | |
| Fragmented implementations | W13, W14, W16 | |
| Inconsistent interfaces and contracts | W1, W2, W5, W8, W11, W19, W24, W26, W27, W31 | |
| Unnecessary coupling | W3, W10, W17 | |
| Poorly defined responsibilities | W4, W10, W17 | |
| Missing abstractions or integration layers | W14, W31, W32 | |
| Inconsistent versioning | W6, W7, W10, W12, W20, W21, W22, W23, W33 | |
| Inefficient data flows | W10 | the production run's data flow (spec → frames → film → catalogue) moves each frame once and keeps a frame set across a resume (ADR-037); the costume rebuild of the Part 3 audit has had a build cache since then (STAGE_I_REVIEW.md); the one finding is the runtime rebuild of W10 |
| Incomplete orchestration | W2, W12, W32 | |
| Weak error handling and recovery | W12, W20, W28 | the production run: lifecycle, directory lock, atomic records, exit hooks, frame resume (STAGE_III_REVIEW.md) |
| Inconsistent diagnostics | W9, W25, W29, W30, W33 | logging: `console.*` is used in `src/cli` only (0 uses in core, lib, engines, pipeline and integrations; measured, M14), the JSON Lines logger is the one channel |
| Performance bottlenecks caused by architecture | — | none found: the measured costs are per-frame render cost on a CPU without a GPU (`config/render-benchmarks.json`, docs/PERFORMANCE.md) and the test run (629 s at `a776401`, README.md), handled by the quick tier (`tests/tiers.json`); STAGE_I_REVIEW.md, "Performance and scalability" |
| Missing infrastructure | W6, W7, W8, W11 | no type-aware linter; unhandled promises are found by a test on TypeScript's own checker (DF7) |
| Technical debt that limits future development | W13, W16, W30 | |
| Systems that technically work but are architecturally suboptimal | W4, W10, W13, W17 | |

## Deferred items (DF1–DF10)

The ids start with DF (deferred) so that they cannot be read as the decision ids D1, D2, … of the internal Stage 1 and
internal Stage 2 decision records.

Re-checked at `a776401`: none of them was done by a Part VI package, and none became necessary for a Part VI criterion.
DF7 was done in the close-out of 2026-12-22.

| # | Improvement (rows) | Reason it is not done in Part VI | Risk | Depends on | Remaining work |
|---|---|---|---|---|---|
| DF1 | One motion source for both renderers and for validation (W13); the root, pelvis and legs have one since locomotion 2.0.0 (ADR-050), the upper body, IK and grasp do not | the rest changes the acting of Cycles production shots and the production motion path; the motion engine is validation only | not doing it: every animation fix is made up to four times, or diverges; doing it: visible changes to Cycles shots | owner approval; the parity pose path (`FAE_POSE_FILE`) promoted to a contract; a per-project opt-in | the contract, the opt-in, visual acceptance on testbeds, then the motion engine's activation gate (ADR-048) |
| DF2 | Split `src/engines/character` into the runtime rig and the character system (W10, W17) | about 54 files and their documentation paths move; `cupScenarioKey` hashes the shared version, so the split must be planned with the validation digests; no behaviour is gained now | not doing it: a rig fix re-keys Stage III tracks, the bundle rebuilds on internal Stage 2 edits, render and character stay mutually dependent; doing it: path churn and digest re-pins | a quiet tree after Part VI; the bundle gate | a re-export entry for one release; the digests re-pinned once, on purpose; decide whether the rig joins the render engine |
| DF3 | Move the validation harnesses out of `src/pipeline`; Blender process management out of the Cycles engine into `src/lib` (W4) | path churn in documents (the docs test checks every named path), tests and CLIs; the guarantee itself comes from X18's closure test | low either way once the guard exists | X18 merged | one mechanical commit each, with a `harness` area that `pipeline` may not import |
| DF4 | One verdict and severity vocabulary (W9) | the unions are in committed reports, benchmark JSON and public contracts; a rename breaks each, and nothing aggregates across engines yet | not doing it: a reader maps words by hand; doing it: format breaks in stored records | a consumer (a cross-engine report) | a mapping layer in core, not a rename |
| DF5 | Stage III results in the shared artefact record; one result-store API for `_physics`, `_deformation`, `_motion`, `_detail` (W14) | no production consumer while the four engines are validation only; three stores are built in CLI files, so it is an API change in four engines | low now; it grows with the first activation | the first activation of a Stage III engine | the activation path of ADR-048 requires a run-mode engine's results to be recorded in the run's artefact record |
| DF6 | Shared vector math (W15) | pinned digests (hair dynamics, motion tracks) depend on the order of float operations; a mathematically equal helper can still move a digest; the gain is small | not doing it: small; doing it: digest churn | none | new code uses `src/core/math.ts`; an existing helper is replaced only with its digest test |
| DF7 | Type-aware linting (unhandled promises first) | done without a linter on 2026-12-22 (`1a6d38f`): `tests/floating-promises.test.ts` asks TypeScript's own checker (already a dev dependency) for every statement that drops a promise in `src`, `tests` and the root configuration files, also in a branch, a union or an array. It found one, in `src/cli/character.ts` (`e2e-failures`), now handled | a promise that is stored or given to a function is not followed; other type-aware rules are not checked | none | a linter only when a second rule is wanted, with its reason in `docs/TECH_STACK.md` |
| DF8 | Finish the command-line seam: the 20 inline commands into `src/cli/commands`, the four engine CLIs behind `fae` (W16) | mechanical; no behaviour gained; better done when a command changes | low | none | one command per commit, `tests/cli-commands.test.ts` as the control |
| DF9 | Scene contract 2.0 in physical units; engine-specific types out of `src/core/scene-contract.ts` | a contract major re-keys every Cycles shot for no consumer | low | a second consumer of the contract (X16's backends) | the contract, its adapters, a re-baseline of Cycles frames |
| DF10 | A shared Python package for the Blender-side helpers (`mh.py`, the generator helpers) (W11) | moving `mh.py` changes `cyclesSourceHash`, re-keying every Cycles frame and the reference library's fingerprints | not doing it: the Python edges stay edges between engine folders, declared and tested since X18 (`e28a458`), with the cross-language cycle | a Cycles adapter version bump that re-keys anyway | the package, the edges declared in it, one re-baseline |

## Open findings handed over by the Part VI packages (CF1–CF16)

Defects and open measurements, not weaknesses of the architecture; listed here so that one place holds every open
item. Classes are those of CLAUDE.md ("Graphify findings"). Rows CF1–CF13 are measured in
`docs/production/CHARACTER_CARRYOVER.md` (X10, merged `85656bf`; numbers, commands and load there); CF14 in
`docs/production/BLENDER_VALIDATION.md` and the integration note of `a776401`.

| # | Finding | Class | Evidence | Production reach | Owner, or what settles it |
|---|---|---|---|---|---|
| CF1 | H1: the default corrective stack is not temporally stable on real animation (4 of 4 probed steps FAIL, 8 of 10 with the default stack of engine 0.6.0; S4n1 PASS) | FIXED_LATER for the default, on the three tracks of its rule (deformation engine 0.7.0, `7870bed`, `b570e90`, merged by `b707510`; tests: `tests/deformation-track.test.ts`, `tests/path-envelope.test.ts`); the engine stays isolated | CHARACTER_CARRYOVER.md §1; the full e2e-01 track identical to the committed one; Part VI: a path envelope keeps the correction's change inside a budget of the skin's motion (largest change 25.85 → 8.00 mm), by a rule committed before the runs (docs/deformation/TEMPORAL.md §12, ADR-052) | none: `PRODUCTION_STAGES_USE_DEFORMATION` is `false` | deformation engine; passes on the three tracks of its rule since engine 0.7.0; on one other motion, outside the rule, the mean depth misses by 0.006 %, and the tracks of motion engine 0.4.0 are not measured |
| CF2 | C5: 90 of 91 garment checks (e2e-02 `sit` 2.07 → 2.42 %); 89 of 91 since skinning 2.0.0 (e2e-03 `reach` 2.25 %, one vertex over the limit) | FIXED_LATER (garment fit 1.1.0 of physics engine 0.3.0, `c774305`, merged by `c58b5b0`; tests: `tests/physics-garment-regressions.test.ts`, `tests/physics-garment-projection.test.ts`) | CHARACTER_CARRYOVER.md §2; [PART2_INTEGRATION.md](../deformation/PART2_INTEGRATION.md), "Not fixed, and why". 0 of 91 checks fail on the exports and 0 of 91 on the body corrected with the default stack. The gate is the 35 exported poses. Between them, fitted alone, 4 of 316 poses with turned joints fail G12 (a hand on its way through a loose hem; as frames of a motion from `stand` or `sit` they pass, on the way back from `reach` to `sit` in 12 steps the middle frame fails) and 3 of 465 blends in which the vertices move in a straight line (an arm at a fifth of its length); G05 and G12 report them | none (`PRODUCTION_STAGES_USE_GARMENT_PHYSICS`) | garment engine |
| CF3 | Braid and afro not at rest: the afro in the e2e-01 helmet (4.02 mm at frame 104) and hood (3.66 mm at 400 guides); the braid at 400 guides in the hood | FIXED_LATER: hair dynamics 1.8.0 (`c00a1ce`, `f713b67`, `fd4d27c`, `96acf54`) holds a strand that is at rest, also under a head that sways by 0.2 mm, and holds every strand two seconds after the head has stopped, wherever it is then (a rule, not physics: up to 398 mm from where the solve alone would take it); every case of the matrix moves 0, and under a figure that breathes no strand moves more than 2.3 mm a frame later than 2.1 s after a turn of the head. Under a nod of ±1° afro strands in the helmet at most 0.7 mm (2.8 mm with 1.7.0) | CHARACTER_CARRYOVER.md §4, `tests/character-detail-dynamics.test.ts`, `tests/character-detail-hair-hood-rest.test.ts` | none (`PRODUCTION_STAGES_USE_CHARACTER_DETAIL`) | none |
| CF4 | The hood is a container; its release step on hood down | The step is FIXED_LATER (hair dynamics 1.8.0, `c00a1ce`, `f713b67`: 52.7 → 0.6 mm long hair, 36.2 → 4.1 mm afro), and its hem stays on the body when the head turns (`fd4d27c`). An afro strand no longer goes through the front of the hood in one frame while it goes up (`96acf54`, `fe3595c`: 36.9 mm with 1.7.0 → 8.0 mm on e2e-03). The container is STILL_OPEN, by design | CHARACTER_CARRYOVER.md §5 | none | a hood garment and the character-detail gate |
| CF5 | Human visual acceptance of the character detail | STILL_OPEN | CHARACTER_CARRYOVER.md §6 | none | the owner |
| CF6 | elMin: `radialRadius` jumped across a radial surface's lowest grid row (158.0 / 173.1 / 138.2 mm on the e2e heads) | FIXED_LATER (collision 1.6.0, `d0cb265`): the row fades out straight down. No effect on the 105 e2e sequences; one opt-in still case it kept moving (4.07 mm a frame) rests | CHARACTER_CARRYOVER.md §7, `tests/character-detail-elmin.test.ts` | none | none |
| CF7 | Cycles S02: the researcher's `Belt` changes its evaluated vertex count (864 → 872 at frame 21): an angle-limited bevel after the armature | FIXED_LATER (`b990a8a`; test: `tests/blender/acting_selftest.py` › `belt_topology`) | CHARACTER_CARRYOVER.md §13 | only with the Cycles backend switched on | Cycles adapter; the fix re-keys every Cycles frame with a belt |
| CF8 | Cycles S03: the operator leans 23–27 cm in one frame at the press start (probable cause `lean_to_reach`, `src/engines/cycles/blender/acting.py`:539, read, not run) | FIXED_LATER (`78f5a07`; test: `press_low_key` of the same file) | CHARACTER_CARRYOVER.md §13 | only with Cycles | Cycles adapter (acting) |
| CF9 | Cycles S03: the operator's right hand jumps 12 cm when the fingertip contact switches on (w > 0.99, `src/engines/cycles/blender/render_contract.py`:394, read) | FIXED_LATER (`78f5a07`; test: `press_low_key` and `one_hand` of the same file) | CHARACTER_CARRYOVER.md §13 | only with Cycles | Cycles adapter (acting) |
| CF10 | Cycles S03: `Pouch-1` fails the probe's step rule (the secondary swing anticipates CF8's jump) | FIXED_LATER (`78f5a07` ends the jump; `e88a429` gives a swinging part its own limit) | CHARACTER_CARRYOVER.md §13 | only with Cycles | follows CF8 |
| CF11 | Cycles S02: `SoleL` / `KneeGuardL` four frames over the rigid-part factor | FALSE_POSITIVE of the rule, fixed there (`e88a429`, `9bf3216`, `dd8246d`): a sole lies beyond the last bone point, and a vertex is now compared with the way the bones it belongs to carry it; the soles and the knee guards follow theirs | CHARACTER_CARRYOVER.md §13 | only with Cycles | none; the rule does not see a step in the pose itself, nor a part that lags behind its bone by less than the helmet's factor |
| CF12 | `character-sequence` CLI: a flag given without a value falls back to its default silently | FIXED_LATER (`6762510`) | X10 review; reproduced by this package's own review on the `a776401` tree: `npx tsx src/cli/character-sequence.ts no-such-project S01 --quality` gets past the option check to the missing project file, while `--quality bogus` is refused (`--quality: one of draft, preview, high, final`). `parse` now refuses a valued option without a value, an unknown option and a repeated one, with the usage line; `tests/character-sequence-args.test.ts` | none (validation CLI) | — |
| CF13 | The Three.js runtime's character is not measured over a whole shot (no probe like the Cycles one) | NEEDS_REPRODUCTION (not measured) | CHARACTER_CARRYOVER.md "What a Cycles shot draws" | — | X19's runs |
| CF14 | C10 Blender validation: PARTIAL. At `a776401` (after `7079ba7`) `blender-validation --only V1,V6`: 21 checks pass, 0 fail (56 not selected); dressing works again (e2e-01-field 34/34, e2e-02 33/48, e2e-03 20/26 appearance checks); V3, V4, V5 not re-run | NEEDS_REPRODUCTION (V3–V5 since the fix) | `docs/production/BLENDER_VALIDATION.md`; the integration note of `a776401` | none | X4 owner (re-run V3–V5; update the document) |
| CF15 | X4 review nits: a TypeError on an appearance without hair; `report.json` `dirty` ignores untracked files; new `c10.json` rows lack regions and diagnostics | The TypeError was in the gated test, not in the glTF import: `tests/gltf-import.test.ts` read the hair item of a request that has none. FIXED_LATER (`7035f86`). `dirty` without untracked files is on purpose (`scripts/blender-validation.mjs`, the comment at the `dirty` field). The `c10.json` rows belong to CF14 | X4 review, `tests/gltf-import.test.ts` | none | none for the first two |
| CF16 | renderer-compare: only parity's `total` pair decides the exit | FALSE_POSITIVE: the documented rule of parity (`docs/BENCHMARKING.md`), read in `src/cli/parity.ts` `verdict()`; gating the renderer pair would be a new, stricter verdict | X3 review | — | none |
