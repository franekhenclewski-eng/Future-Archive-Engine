# Part II known limitations

> **Historical.** This list records internal Stage 2 Part II (global stage 3) and its follow-ups up to Part III.
> It is kept as written and not updated. Current open items: [../KNOWN_LIMITATIONS.md](../KNOWN_LIMITATIONS.md)
> (all engines) and, for the character system,
> [STAGE3_DEPENDENCIES.md](STAGE3_DEPENDENCIES.md) and [STAGE2_ACCEPTANCE_CHECKLIST.md](STAGE2_ACCEPTANCE_CHECKLIST.md).

What Part II does not do, or does only partly. Each item says how it was found and what would close it. The first
section lists what the follow-up work on 2026-12-06 closed or reduced, so that the remaining items can be read
against it.

## Closed or reduced in internal Stage 2 Part III (2026-12-07, generator 1.3.0)

The items below the Part III table are kept as they were written, as the baseline. Read them against this table.
What Part III leaves open is in [STAGE2_PART3_LIMITATIONS.md](STAGE2_PART3_LIMITATIONS.md).

| Part II item | Now | Where |
|---|---|---|
| Age causes two C4 failures (bench-04, bench-06) | C4 passes on all 11 bodies; no threshold changed | [C10_DEFORMATION_IMPROVEMENTS.md](C10_DEFORMATION_IMPROVEMENTS.md) |
| C10 fails for 8 of 9 bodies | still 8 of 9; smaller for four bodies (bench-04's seat and thigh fixed at the cause). The rest needs pose-space correctives (global stage 4) | [C10_DEFORMATION_IMPROVEMENTS.md](C10_DEFORMATION_IMPROVEMENTS.md) |
| Posture is not built; it sat in `body.posture` | Posture is its own spec layer (`posture.habitual`) with its own fingerprint, outside the body. Static postures are checked (seat range, overhead reach). The habitual offsets are still not drawn | [POSTURE_SYSTEM.md](POSTURE_SYSTEM.md) |
| No hair, no skin shading | CC0 hair, garments, shoes, skins and eyes fitted to generated bodies and checked in six poses (opt-in `character.ts dress`) | [CLOTHING_FIT_SYSTEM.md](CLOTHING_FIT_SYSTEM.md), [HAIR_APPEARANCE_SYSTEM.md](HAIR_APPEARANCE_SYSTEM.md) |
| Generated characters had no end-to-end check | 14-step end-to-end run on four new test characters, with controlled failure cases | [END_TO_END_VALIDATION.md](END_TO_END_VALIDATION.md) |
| An explicit `FAE_BLENDER` that did not exist was skipped silently | Now an error naming it | [DETERMINISM_AND_RECOVERY.md](DETERMINISM_AND_RECOVERY.md) |

## Closed or reduced on 2026-12-06 (generator 1.2.0)

| Was | Now | Where |
|---|---|---|
| The arms sank into the torso in P0: 26 new self-intersecting pairs, edges compressed to 0.13, 8 folded faces at the shoulder | The shoulder skin weights are smoothed over the surface (`SKIN_SMOOTHING`, fixed boundary). bench-01 P0 shoulders: 0 new pairs, 0 folded, minimum edge 0.24 | [DEFORMATION.md](DEFORMATION.md) |
| Pose compatibility was not measured (C10) | Six reference poses, judged against the unproportioned reference, reported by every `character generate` | [DEFORMATION.md](DEFORMATION.md) |
| No eyes, teeth, brows or lashes | Eyes, brows, lashes, teeth and tongue are fitted to every generated head and checked in C4 (`proxy.*.skinIntersections.new`) | [HEAD_AND_FACE_GENERATION.md](HEAD_AND_FACE_GENERATION.md) |
| Strong face controls could push the lips into each other unseen (ctrl-face-broad-strong failed C4 at the lips) | New self-intersections that the surface targets cause are found against the plain base mesh. They are separated along the normals, or the targets are reduced if that fails, and reported. ctrl-face-broad-strong now passes C4 | [HEAD_AND_FACE_GENERATION.md](HEAD_AND_FACE_GENERATION.md) |
| Age was in the spec but not built | MakeHuman's young/old age blend, from 25 to 90 years, on the surface | [BLENDER_GENERATION_PIPELINE.md](BLENDER_GENERATION_PIPELINE.md) |
| MPFB was not installed or run | Installed by `scripts/setup-mpfb.sh` (pinned SHA-256, outside the repository) and run behind the provider adapter; compared on bench-03 | [MPFB_ADAPTER.md](MPFB_ADAPTER.md) |
| Generated bodies could not be used in a film | `cast[].body` in the spec; Cycles appends `body.blend`, Three.js draws it through the shared identity model; a body failing C1 or C4 is refused | [GENERATED_BODIES_IN_PRODUCTION.md](GENERATED_BODIES_IN_PRODUCTION.md) |
| Production rendering stayed on Blender 4.5.17 | The production role is Blender 5.0.1 (re-baseline results in [BLENDER_ENVIRONMENT.md](../BLENDER_ENVIRONMENT.md)) | [BLENDER_ENVIRONMENT.md](../BLENDER_ENVIRONMENT.md) |
| D3 was measured on one shot | Accepted by the owner as a new-production default (option G); existing productions are unchanged | [STAGE1_DECISIONS.md](../engine-evaluation/STAGE1_DECISIONS.md) |

## Bodies

- **C10 fails, relative to the reference, for 8 of the 9 bodies.** The failures are a few percent more contact than
  the unproportioned reference (arms against the torso, fingers), a few more folded faces in the deep sit, and, for
  bench-04, seat and inner-thigh edges stretched to about twice the reference in walk and sit
  ([DEFORMATION.md](DEFORMATION.md)). A production reports a C10 failure but does not refuse the body.
  - Fix: better hip and thigh weights or pose-space corrective shapes. MPFB's own weights cut through less in walk
    and sit; compare them first ([MPFB_ADAPTER.md](MPFB_ADAPTER.md)).
- **The base asset's own limits, also present in the reference:**
  - the curled fingers of a relaxed hand intersect each other (about 220–270 pairs);
  - the overhead pose folds about 8 faces at the shoulder;
  - the deep sit stretches the crotch up to 7–8×.

  These need work on the base asset's weights or corrective shapes, not on the generator.
- **Age causes two C4 failures.** bench-04 (55 years) compresses four small seat edges to 0.43 (limit 0.6). bench-06
  (63 years) stretches 28 neck edges to 1.75 (limit 1.6), and its teeth cut the skin in 3 new pairs. Without age,
  both pass, except one eye pair on bench-06. Two smoothing variants made other results worse and were rejected. The
  gates were not loosened: a production refuses these bodies, and the testbed bodies use ages 30 and 32
  ([BENCHMARK_BODIES.md](BENCHMARK_BODIES.md)). Fix: age-aware proxy fitting at the mouth and a seat-edge
  constraint in the solve.
- **Age shapes the surface only.** fae-anthro has no age term, so the skeleton does not change with age.
- **Posture is not built.** `posture` (e.g. bench-06's `stooped`) is a pose, not anatomy. It belongs with the acting
  library (global stage 4), and the generated body is always built upright.
- **No hair, no skin shading.** The CC0 set has no hair the generator uses. The views and sheets are neutral clay
  with the head proxies; they are geometry references, not character renders.
- **Narrow calibration.** fae-anthro 1.1.0 comes from three bodies; each end of the skeletal-form axis is one body
  ([ANATOMICAL_FOUNDATION.md](ANATOMICAL_FOUNDATION.md)).
- **Soft-tissue shape** (`shape.*`) moves only through MakeHuman's measure targets. Girths are recorded, not solved
  to a target. Build 0.9 (bench-04) reads as stocky rather than heavy.
- **Asymmetry is skeletal plus four paired face targets.** There is no asymmetric soft tissue.
- **One topology.** All bodies share the base mesh. Extreme shapes beyond the targets' range are not possible
  without new targets (none were downloaded).

## Generated bodies in productions

- **Face, eyes and teeth are not used in a film.** `body.blend` holds the rig and body only, because the sealed suit
  covers the face. An unmasked character would need the head proxies in the builder.
- **The Three.js runtime draws the generated body only through the shared identity model**
  (`threejs.cinematicIdentities`); otherwise it draws the procedural character. The validator warns about this.
- **The character's height must match the spec's stature within 5 mm**, because locomotion and framing use the
  character height.
- **Only the testbed uses it.** ARCHIVE 001–003 are protected and the validator refuses a body there.

## Generation and measurement

- **Measurements are taken in P0**, which is fine for joint centres. Hand mesh length is measured in the hanging
  pose. Foot length is the skin extent, so it includes the toes' current curl.
- **Five solver iterations.** The largest residual is ≤ 3.1 mm on the benchmarks (bench-06, a 1.95 m body with
  +2 SD legs). An extreme request could need more.
- **Cross-version comparison was done for one body (bench-03, generator 1.1.1).** Its hashes differ by rounding while
  the geometry is the same; see [BENCHMARK_BODIES.md](BENCHMARK_BODIES.md).
- **One Blender process at a time** (peak memory ~1,000 MB each with views); the generation is not parallelised.
- **MPFB has no per-segment control.** It fails C1 on bench-03 (shoulder −4.6 %, foot −6.3 %), so it stays a
  comparison provider.

## Technology

- **The MakeHuman application was not installed** (AGPL-3.0); MPFB covers the comparison.
- **`scripts/setup-blender.sh`:** see [BLENDER_ENVIRONMENT.md](../BLENDER_ENVIRONMENT.md) for which branches have run.

## Visual review

- **C11 and C15 are open.** The sheets in `docs/character-system/benchmark/` were sent to the owner for review.
  Nothing here declares the bodies' appearance approved.

## Internal Stage 1 decisions (global stages 1 and 2)

- **D1 option B** (foot contact 3 as a new-production default) was approved while the boot-vertex floor check is
  still open. A new production should check its kneel framing. *Since 2026-12-22 option B is 2.0.0 and writes nothing:
  locomotion 2.0.0 replaced contact model 3 ([../FOOT_CONTACT.md](../FOOT_CONTACT.md)).*
- **D4:** a per-shot strength matches the level of the medium, not its shape (Cycles' lit cone against the pass's
  flatter veil). It was validated on two shots.

## Repository preflight

- **GitHub webhooks could not be inspected.** `gh api repos/<owner>/<repo>/hooks` returns HTTP 403 ("Access to this
  GitHub API path is not permitted through this proxy"). This was checked at the start of Part II, at its end and
  again on 2026-12-06 and 2026-12-07 (Part III). No webhook configuration was verified, and none is claimed. CI status was read through the
  Actions API.
