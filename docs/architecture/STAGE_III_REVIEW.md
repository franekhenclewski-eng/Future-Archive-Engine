# Stage III review: Parts I–VI

Brief §17.1, Stage III (global stage 4). Scope ([README.md](README.md), "Stages"): the physics engine (Parts I and II),
deformation (Part III), motion (Part IV), character detail (Part V), all four validation only, and Part VI's production
modules in `src/pipeline` and `src/lib/media`. Reviewed at `a776401`, while Part VI is still running: rows that depend
on a Part VI package not yet integrated say "pending" and name it; X20 completes them on the final state (at `7beda4a`
for X16, X17, X18 and the group GC; the rows keep their `a776401` measurements). Labels:
*measured* (M1–M14 of [README.md](README.md), or the command in the line), *read* (file and line), *judgement*. Register
rows (W…) and open findings (CF…) are in [CROSS_STAGE_WEAKNESSES.md](CROSS_STAGE_WEAKNESSES.md).

## Complete architecture of Parts I–VI

- Parts I–V are four engines, each with a manifest, an entry, its own documents and decision records:

  | Part | Engine | TypeScript files / lines | Python files / lines | Version (contract) | Decision records |
  |---|---|---|---|---|---|
  | I–II | physics (solver adapter, cloth, garment fit, attachment, foot anchoring) | 40 / 9,097 | 1 / 157 | 0.2.0 (1.0.0) | ADR-001–014, `docs/physics/adr/` |
  | III | deformation (skinning, correctives, soft tissue, temporal) | 27 / 7,916 | 1 / 202 | 0.4.0 (1.4.0); 0.5.0 (2.0.0) since skinning 2.0.0 | ADR-015–028, `docs/deformation/adr/` |
  | IV | motion (rig identity, IK, locomotion, contacts, motion QC) | 20 / 7,485 | 1 / 189 | 0.2.0 (1.0.0) | none of its own; `docs/motion/README.md` |
  | V | character-detail (hair, face, eyes, oral, secondary, timeline) | 33 / 16,868 | 3 / 1,229 | 0.3.0 (2.2.0) | ADR-029–033, `docs/character-detail/adr/` |

  *(measured, M1, M8; read: each `manifest.ts`, lines 8–9; `git ls-files 'docs/*/adr/*'`)*
- Part VI is not an engine: it adds production modules to `src/pipeline` and `src/lib/media` with decision records
  ADR-035–040, 043–045 and 047–049 in `docs/production/adr/`; ADR-041 and ADR-042 (group GC) and ADR-046 (X16) are not
  written at `a776401`, and ADR-034 (the Jolt evaluation) is reserved in the register of `docs/README.md`. *(read)*
  All four are written since (ADR-041 and ADR-042 with WP10 and WP9, ADR-046 with X16, ADR-034 with the Jolt
  evaluation; [FAE_ARCHITECTURE.md](FAE_ARCHITECTURE.md), "Architectural changes implemented").
- Judgement: the split by Part is clean, each engine has one subject; the cost is that each engine re-built small
  infrastructure (run modes, fingerprints, stores), part of which X7 and X8 have since merged (W1, W5).

## Internal responsibilities and dependencies

- Declared dependencies: physics → character; deformation → none; motion → character, physics, deformation;
  character-detail → character, deformation, physics, motion. *(read: the four `manifest.ts`, `dependsOn`)*
- Imports (value / type-only): physics → core 8/1, physics → character 1/0; deformation → core 6/1; motion → core 5/1,
  motion → character 5/0, motion → physics 1/0; character-detail → core 10/1, character-detail → character 4/0,
  character-detail → deformation 2/0, character-detail → motion 1/0, character-detail → physics 1/0,
  character-detail → `src/lib/media` 0/1. *(measured, M2)*
- The declarations and the imports differ both ways: motion declares deformation and imports nothing of it; deformation
  declares nothing and its Blender tool imports the character generation Python
  (`src/engines/deformation/blender/rig_tool.py`:32). *(measured, M2, M9)* → W11.
- Public surfaces: physics 306 names (2 `export *` lines), deformation 229 (0), motion 377 (18), character-detail 714
  (21). *(measured, M3)* → W7.
- Judgement: the dependency direction is right (later Parts build on earlier ones, nothing points back), and the
  surfaces are far wider than any consumer needs: no production code uses them yet.

## Shared infrastructure and common services

- Run modes: one resolver, `src/core/run-mode.ts` (81 lines), used by the four engines since X7; each engine's
  `modes.ts` is a frozen definition plus a call. *(measured, M6; read)* → W1 (fixed).
- Canonical JSON and hashing: one module, `src/core/canonical.ts`, since X8; the character-detail timeline's `digest`
  and the frame-set `canon` stay apart on purpose (ADR-049). *(read)* → W5.
- Result stores: each engine keeps its own fingerprints and its own folder (`output/_physics`, `_deformation`,
  `_motion`, `_detail`); none uses the internal Stage 2 artefact index. *(read; measured, M13)* → W14.
- Small vector helpers are redefined per file: `cross` 15 times at top level, `dot` 13, `clamp` 4, `lerp` 5.
  *(measured, M6)* → W15.
- Error classes: character-detail 3; physics, deformation and motion none. *(measured, M5)*
- Judgement: the run-mode and hashing merges removed the duplicates that could change behaviour; what remains
  duplicated (stores, vector helpers) costs maintenance, not correctness.

## Character, deformation and motion architecture

- The deformation engine evaluates skinning (linear, dual-quaternion, hybrid), correctives and soft tissue on a
  generated body's rig export; results are validation tracks and reports. *(read: `docs/deformation/README.md`)*
- The motion engine builds tracks (bone rotations, root, foot plants, contacts, object poses) for a MakeHuman-rigged
  generated body and checks them with deterministic motion QC; its run modes refuse `production-opt-in` on every path
  and every mode but `disabled` for ARCHIVE 001–003. *(read: `docs/motion/README.md`, "Status and safety")*
- Character motion exists in four generations (the Three.js rig, the Cycles adapter's `acting.py` and
  `locomotion.py`, the internal Stage 2 grasp, the motion engine). *(read)* → W13.
- The motion engine keys scenarios by the character engine's version (`src/engines/motion/fingerprint.ts`:53). *(read)*
  → W10.
- H1 (temporal stability of the default corrective stack on real animation) fails on 4 of 4 probed steps; C5 passes
  90 of 91 garment checks. *(read: `docs/production/CHARACTER_CARRYOVER.md`, §1, §2)* → CF1, CF2.
- Judgement: the validation engines are well built for what they are (measured, deterministic, refused for
  production); the open architectural question is the motion source (W13, DF1), and it is the owner's.

## Appearance and secondary systems

- Character detail (Part V): hair (strands, cards, shell, dynamics), face, eyes, oral anatomy, secondary motion and a
  timeline, as a validation engine with five decision records. *(read: `docs/character-detail/README.md`,
  `docs/character-detail/adr/`)*
- Internal Stage 2's appearance (garments, hair, skin, eyes) reaches production only through the opt-in production
  appearance, off at the head; character detail has no production path. *(measured, M8)*
- Open: the braid and the afro are not at rest under the helmet and the hood (CF3); the hood is a container by design
  (CF4); human visual acceptance is outstanding (CF5); `radialRadius` jumps across a radial surface's lowest row with
  no measured effect (CF6). *(read: `docs/production/CHARACTER_CARRYOVER.md`)*
- Judgement: two appearance systems exist (internal Stage 2's, made in Blender, and Part V's detail, measured in
  TypeScript); they are compatible by data (the same generated heads) but not joined by a contract; that is acceptable
  while character detail is validation only and becomes a precondition of its activation (ADR-048's path).

## Simulation and evaluation boundaries

- "Validation only" holds at the head: of the four engines, the production closure reaches only each `manifest.ts`.
  *(measured, M2)*
- The production flags (`PRODUCTION_STAGES_USE_DEFORMATION`, `…_MOTION`, `…_CHARACTER_DETAIL`,
  `…_GARMENT_PHYSICS`, and `PRODUCTION_RENDERERS_DRAW_APPEARANCE`) are read from the manifests and all `false`.
  *(measured, M13; `tests/engine-contracts.test.ts`)*
- The boundary is tested per engine by three different word greps (`tests/physics-garment-pipeline.test.ts`,
  `tests/deformation-engine.test.ts`, `tests/character-detail-boundary.test.ts`), not by one closure test. *(read)* →
  W4; the closure guard with its negative controls came with X18 (merged `6194be8`), W4 PARTIAL (the move is DF3).
- Physics: one solver (Rapier, the deterministic build `@dimforge/rapier3d-deterministic-compat` 0.21.0) behind an
  adapter. *(read: `package.json`; `docs/physics/ARCHITECTURE.md`)*
- Judgement: the simulation and evaluation code is fenced off from production by data (manifest activation) and by
  tests; the fence is real but tested three ways (W4).

## Renderer and production integration

- A production draws characters through the internal Stage 1 runtime (Three.js) or, behind a switch, the Cycles adapter;
  no Stage III engine is called by either. *(measured, M2, M8)*
- The render stage dispatches on the backend name (19 places in orchestration). *(measured, M13)* → W31; FIXED since
  by X16 (render-backend interface, ADR-046, merged `c59ebb8`).
- Unified character preparation (X2, `src/pipeline/character-production.ts`, contract `fae.character.production/1`,
  ADR-045) exists and no run calls it. *(measured, M2)* → W32; FIXED since by X17 (merged `a9322ab`).
- Cycles-specific findings (the researcher's belt changes its vertex count; the operator's lean and hand jumps in
  S03) affect only runs with the Cycles backend on. *(read: `docs/production/CHARACTER_CARRYOVER.md`, §13)* → CF7–CF11;
  FIXED since (`b990a8a`, `78f5a07`, `e88a429`).
- Judgement: the renderer seam is the least finished part of Stage III's production integration; X16 and X17 are
  the right next steps and both are planned. (Both merged since, `c59ebb8` and `a9322ab`; what a third backend still
  needs outside the registry is listed in ADR-046.)

## Production orchestration and delivery

- Part VI modules and their decision records (lines, test files that import them): run lifecycle `lifecycle.ts` 603
  (ADR-035; 5 test files), jobs `jobs.ts` 320 and scheduler `scheduler.ts` 631 (ADR-036; 6 and 3), frame persistence
  `src/lib/media/frames.ts` 902 (ADR-037; 11), preflight `preflight.ts` 1,254 (ADR-038; 4), encode and validate
  `src/lib/media/encoding.ts` 299 and `src/lib/media/encode-frames.ts` 101 (ADR-039; 9 and 2), catalogue
  `catalogue.ts` 1,548 (ADR-040; 7), resources and retention `resources.ts` 687 and `clean.ts` 571 (ADR-043; 4 and 1),
  pipeline seams `staging.ts` 158 and `src/pipeline/stages` (ADR-044; 3), character contract `character-production.ts`
  553 (ADR-045; 2), derived scenes `production-plan.ts` 815 and `derive.ts` 91 (ADR-047; 1 and 3). Supporting: the
  journal `journal.ts` 358 (12), `run-signals.ts` 99 (3), `dir-lock.ts` 527 (12), the runner `runner.ts` 615 (10),
  `deliver.ts` 244 (3). *(measured: `wc -l`; `grep -lE "src/pipeline/<module>\.js" tests/*.test.ts | wc -l`)*
- A run has twelve stages (`src/pipeline/run-context.ts`:20), seven statuses (`src/pipeline/lifecycle.ts`:36: running,
  stopped, succeeded, awaiting-approval, failed, interrupted, cancelled) and three stop points
  (`src/pipeline/lifecycle.ts`:342); an involuntary end is recorded as interrupted and a requested one as cancelled
  (`src/pipeline/run-signals.ts`:47-54). *(read)* → W18 (the stop stages listed twice).
- Failures that must not be retried are one class, `PermanentError`, tested in five places. *(measured, M5)*
- Blender process control: residual gaps after X1 (no abort signal into scene builds; `kill -9` orphans Blender; a
  temporary build-cache file can remain). *(read: X1 record)* → W28; FIXED since by X19 O1 and the Part VI close-out.
- Delivery compares the QC report's absolute film path with the recorded relative one (`src/pipeline/deliver.ts`:151,
  `src/engines/qc/report.ts`:28). *(read)* → W27; pending WP9 and WP10 (render-configuration snapshot, delivery
  transports, retrieval verification, a CI delivery job; group GC). Both merged since (`95670ca`, `e6789af`) without
  changing this comparison (re-read at `7beda4a`: `src/pipeline/deliver.ts`:229). Fixed on 2026-12-22: the report names
  its film as records do (`summarize`, `recordedPath`), and delivery reads that path back; W27 is FIXED.
- New content keys written in Part VI do not use the strict canonical encoding ADR-049 prescribes. *(read)* → W19; FIXED
  since by the Part VI close-out.
- Judgement: the lifecycle, the lock, the journal and frame persistence are the most carefully tested part of the
  code base (12 test files each for the journal and the directory lock); orchestration is complete for one backend and
  one host, and its remaining gaps are named above with their packages.

## Integration with internal Stage 1 and internal Stage 2

- Internal Stage 1 (global stages 1 and 2): Part VI wraps the internal Stage 1 run (the same twelve stages) with a
  lifecycle, jobs and a catalogue; X7 made engine activation one mechanism for every engine (`fae engines`, ADR-048).
  *(read; measured, M8)* → W2 (fixed).
- Internal Stage 2 (global stage 3): generated bodies enter a production through the cast and are prepared inside the
  render stage; the production path does not compare a body's generator sources (STILL_OPEN since X9). *(read:
  `src/pipeline/generated-bodies.ts`:63-76)* → W12, W23, W24; FIXED since by the Part VI close-out.
- The production preflight imports the experimental appearance runner for one function. *(read:
  `src/pipeline/preflight.ts`:52)* → W3; FIXED since by X18 (merged `6194be8`).
- The preflight's brief coverage still says the character contract does not exist (`src/pipeline/preflight.ts`:118-124).
  *(read)* → W25; FIXED since by X17 (merged `a9322ab`).
- Judgement: integration with internal Stage 1 is direct and tested; integration with internal Stage 2 is the weakest
  seam of the system, and it is where the high-severity rows of the register are (W12, W20, W23).

## Long-term extensibility and maintainability

- The activation path for a Stage III engine is written (ADR-048, "The activation path"): a consumer stage, with the
  engine's results recorded in the run's artefact record and a spec field for the project's opt-in; evidence on testbed
  copies and QC checks; then the manifest switch with a version bump; ARCHIVE stays refused. None of the four has
  started it. *(read: `docs/production/adr/ADR-048-engine-activation.md`)*
- Before activation, two preconditions are open: results recorded in the artefact index (W14, DF5) and the motion
  source (W13, DF1). A third, a declared and tested Python boundary, is met since X18 (`e28a458`, merged `6194be8`):
  W11 is PARTIAL, its shared Python package deferred (DF10). *(judgement, from the register)*
- Size: the four Stage III engines are 41,366 TypeScript lines, 38 % of the 108,019 lines of `src`. *(measured, M1)*
- Documentation: 40 Markdown files in the four engines' document folders besides their decision records.
  *(measured: `ls docs/physics docs/deformation docs/motion docs/character-detail | grep -c '\.md$'`)*
- Judgement: Stage III is maintainable as four validation libraries with a shared run-mode and hashing core; it becomes
  expensive to maintain if it stays validation only for long, because its wide surfaces (W7) are versioned without a
  consumer to tell which names matter.

## What holds

- The four Stage III engines are validation only, by manifest activation and by test, and refused for ARCHIVE.
- One run-mode resolver and one canonical hashing module replaced the per-engine copies (X7, X8), each with a test
  written on the old code first.
- The Part VI run has a lifecycle with explicit statuses, a directory lock, a journal, frame persistence across a
  resume and one retry classification, each with its own decision record and tests.
- Every Part records its decisions as numbered ADRs (ADR-001–033 and ADR-035–049 as written). Part IV's two, ADR-026
  and ADR-027, are deformation decisions filed with the deformation records (`docs/deformation/adr/README.md`:3); the
  motion engine Part IV built has no decision record of its own, and no title in the register (`docs/README.md`, "ADR
  register") names it.

## Findings

W1 (fixed), W2 (fixed), W3, W4, W5 (partial), W7, W10, W11, W12, W13, W14, W15, W18 (fixed), W19, W23, W24, W25,
W27 (fixed), W28, W31, W32, W33; open defects CF1–CF12, CF14.

## Not examined, and why

- Physical accuracy of the solvers and of the skinning methods: measured by each engine's own benchmarks and decision
  records, not an architecture question.
- The Three.js character over a whole shot: no probe exists (CF13); X19's runs.
- The Jolt evaluation (ADR-034): not written at `a776401`; merged since (`c66c438`), an opt-in solver adapter with
  Rapier as the default, not reviewed here.
- Completed after `a776401` (X20, re-checked at `7beda4a`): the render-backend interface (X16, `c59ebb8`), run wiring
  and the character preparation (X17, `a9322ab`), the architecture guards and the preflight boundary repair (X18,
  `6194be8`), the render-configuration snapshot and delivery transports (WP9 `95670ca`, WP10 `e6789af`). Pending: the
  scenario evidence (X19), completed by X20 on the final state.
