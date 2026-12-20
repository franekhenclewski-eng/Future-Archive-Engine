# Internal Stage 2 Part III (global stage 3): recommendations for subsequent work

What to do next, in priority order, with the reason and what each step depends on. Limitations as they stand:
[STAGE2_PART3_LIMITATIONS.md](STAGE2_PART3_LIMITATIONS.md). Stage ownership:
[../CROSS_STAGE_GENERATION_ROADMAP.md](../CROSS_STAGE_GENERATION_ROADMAP.md).

## Needs the owner first

| # | Decision | Why it blocks |
|---|---|---|
| O1 | C11 (visual quality) and C15 (production readiness of generated characters): accept, or list what is missing | both stay open by rule; nothing here marks them accepted ([VISUAL_QUALITY_BENCHMARK.md](VISUAL_QUALITY_BENCHMARK.md)) |
| O2 | Whether productions may select clothing and hair (a spec field) | it changes what a film can contain; until then the appearance stage stays opt-in and off the production path |
| O3 | Downloads for the gaps: lab coat, gloves, facial hair (MakeHuman community, per-item licence); Poly Haven / ambientCG fabric sets; Blender Studio base meshes (49 MB) | each needs approval and a per-item licence read ([ASSET_DISCOVERY.md](ASSET_DISCOVERY.md)) |
| O4 | Look approval for any generated character before it appears in a film | approved character designs are the owner's |

## Internal Stage 2 (character) work that remains

1. **Appearance in the Three.js runtime.** The runtime does not draw garments or hair yet, though `dressed.glb` is
   exported. Card hair needs alpha-to-coverage or sorting. Without this, an approved look cannot reach a Three.js
   film.
2. **Teeth and lips.** Without expression shapes, the teeth cut the lips past about 8° of jaw opening. Either limit the
   jaw range per head, or add lip-corrective targets. Facial animation is global stage 4; a static corrective is not.
3. **Hair–garment collision** for long hair over shoulders and collars, as a static resolve like hair–hat.
4. **Parametric hair and fabric colour**: a material parameter over the asset's texture. Today each item has
   exactly its own texture.
5. **Anthropometric survey fit** for the proportion ranges (engineering bounds today).
6. **`PhysicalValue` for object masses and grasp limits** (the sources are already recorded as strings).

## Stage III (global stage 4) dependencies, prepared here

1. **Pose-time interpenetration.**
   - What fails: the remaining C10 contact failures and the appearance poke-through at the neck and upper arm in
     skinned poses.
   - Why: both come from linear blend skinning.
   - Fix: corrective shapes or pose-time collision, judged by the same gates, unchanged.
2. **Arm IK to a solved grip**, then grasp approach and release.
3. **Cloth dynamics** on the fitted garments. The per-pose measurements are the regression test.
4. **Motion for generated bodies**, recorded as an `animation` artefact that depends on the body.

## Shared infrastructure

1. **A persistent artefact index per project**, built from the reports' `artifact` records, used by the runners to
   plan partial regeneration.
2. **Asset registry wired into spec validation** once O2 is decided.
3. **Record adapters for other domains**, added by the stage that owns each one.

## Recommendation for Part IV

Part IV (if internal Stage 2 continues) should be small and visual:

- the Three.js appearance path (item 1);
- the teeth–lip corrective (item 2);
- one approved generated character carried through a draft film.

That character must not be in ARCHIVE 001–003 unless the owner asks. Everything else on this list depends on Stage III
or on owner decisions.
