# Skin surface and morphology (brief §7)

Stage III Part III (global stage 4). What the deformation engine does to the skin surface, which body shapes it was run
on, the ranges those cover, and what it detects and reports when something it was given does not fit the body. The C10
rule and its thresholds are unchanged throughout ([adr/ADR-019-c10-methodology.md](adr/ADR-019-c10-methodology.md)).
Decision record: [ADR-024](adr/ADR-024-morphology.md).

## 1. Skin surface: geometry or shader detail (§7.1)

| effect | what Part III does | how it is measured | where |
| --- | --- | --- | --- |
| surface compression (creases collapsing) | geometry: `tension-relax` re-solves strained skin at the hip and thigh; `skin-contact` holds each body part's smallest edge ratio | C10 `edgeMin` | [CORRECTIVES.md](CORRECTIVES.md), [C10_DIAGNOSIS.md](C10_DIAGNOSIS.md) |
| surface stretching | geometry: the same two correctives; `skin-contact` holds each body part's largest edge ratio | C10 `edgeMax` | same |
| localized skin deformation at contacts | geometry: `skin-contact` flattens both sides where the body passes through itself (thigh on belly, arm on trunk, fingers) | C10 `newIntersections`, pairs by kind of contact | same |
| dynamic folds, wrinkles | none. No geometric fold or wrinkle is generated, and no wrinkle or normal map exists | — | deferred |
| normal and tangent stability | the engine outputs positions only; normals and tangents are left to the consumer, which recomputes them (Blender) or skins them (Three.js); no renderer reads corrected positions yet | not measured | [OUTPUT_CONTRACT.md](OUTPUT_CONTRACT.md) |

**The rule applied.** Every effect that changes the silhouette, a contact or what the garment engine collides with is
geometry: the body passing through itself, crushed creases, over-stretched bands. They are measured by C10 and by the
Part II gate ([PART2_INTEGRATION.md](PART2_INTEGRATION.md)), which reads the corrected body as a collider. Effects that
would not change geometry (fine wrinkles, pores, folds that do not touch anything) belong to shading, and Part III adds
none. Nothing in Part III uses shading to hide a geometric defect: no shader, material or texture was changed, and every
C10 number is measured on geometry. Facial deformation and hair stay out of scope (Part V): the head's largest
correction is 0.00 mm in every Part II pose.

## 2. Bodies the engine was run on (§7.2, §7.3)

Sixteen generated bodies, all built by the internal Stage 2 (global stage 3) character generator from the
`fae-anthro@1.1.0` proportion model. The values below are the generator's inputs (`request.json`), which both generator
builds used. Part III adds no body-shape parameter of its own: shape comes only from this parameter model, through the
body's geometry and weights.

| body | height (m) | gender | muscle | weight | age | shoulder half-width (m) | hip half-width (m) | upper arm (m) | thigh (m) | asymmetry |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| e2e-03-senior-petite | 1.53 | 0 | 0.25 | 0.30 | 74 | 0.1432 | 0.0898 | 0.2225 | 0.3517 | 0 |
| bench-02-petite-slim | 1.55 | 0 | 0.35 | 0.15 | 24 | 0.1451 | 0.0909 | 0.2254 | 0.3563 | 0 |
| bench-07-senior-small-head | 1.60 | 0.2 | 0.30 | 0.35 | 74 | 0.1573 | 0.0950 | 0.2319 | 0.3722 | 0 |
| bench-03-average-intermediate | 1.70 | 0.5 | 0.50 | 0.50 | 40 | 0.1815 | 0.1017 | 0.2451 | 0.4024 | 0 |
| ctrl-face-broad-strong | 1.70 | 0.5 | 0.50 | 0.50 | 40 | 0.1815 | 0.1017 | 0.2451 | 0.4024 | 0 |
| ctrl-face-long-narrow | 1.70 | 0.5 | 0.50 | 0.50 | 40 | 0.1815 | 0.1017 | 0.2451 | 0.4024 | 0 |
| ctrl-hands-feet-large | 1.70 | 0.5 | 0.50 | 0.50 | 40 | 0.1815 | 0.1017 | 0.2451 | 0.4024 | 0 |
| bench-04-heavy | 1.74 | 1 | 0.40 | 0.90 | 55 | 0.2065 | 0.1071 | 0.2488 | 0.4152 | 0 |
| bench-05-muscular-female | 1.74 | 0 | 0.90 | 0.30 | 29 | 0.1844 | 0.0967 | 0.2574 | 0.4000 | 0 |
| e2e-01-standard | 1.75 | 0.7 | 0.50 | 0.45 | 34 | 0.1938 | 0.1064 | 0.2515 | 0.4190 | 0 |
| e2e-01-standard-field | 1.75 | 0.7 | 0.50 | 0.45 | 34 | 0.1938 | 0.1064 | 0.2515 | 0.4190 | 0 |
| testbed-operator-athletic | 1.79 | 1 | 0.70 | 0.35 | 30 | 0.2272 | 0.1082 | 0.2649 | 0.4359 | 0 |
| testbed-security-heavy | 1.84 | 1 | 0.55 | 0.85 | 32 | 0.2218 | 0.1119 | 0.2631 | 0.4391 | 0 |
| bench-01-athletic-tall | 1.851 | 1 | 0.71 | 0.35 | 30 | 0.2368 | 0.1112 | 0.2740 | 0.4597 | 0 |
| e2e-02-tall-heavy | 1.93 | 1 | 0.60 | 0.85 | 47 | 0.2380 | 0.1152 | 0.2876 | 0.4624 | 0 |
| bench-06-tall-lean-asymmetric | 1.95 | 1 | 0.30 | 0.10 | 63 | 0.2241 | 0.1229 | 0.2935 | 0.4938 | 0.7 |

The `ctrl-*` bodies differ from `bench-03` in face shape and in hand and foot size, not in the trunk and limbs listed
here. `e2e-01-standard-field` has the same body geometry as `e2e-01-standard` (equal `geometryHash`, another request). `proportions` is 0.5 in
every request: the proportion differences come from the model's own segment lengths for each height, gender and age,
not from that parameter. bench-06 is the only body with left–right asymmetry (amount 0.7: shoulder factor 1.0066 left
against 0.9934 right, smaller differences in arm, leg, hand and foot).

**Build note.** The four e2e rig exports match their stored generator 1.5.0 bodies exactly. The twelve `bench-*`,
`ctrl-*` and `testbed-*` requests were stored by generator 1.4.0; their rig exports rebuild those requests with the
current (1.5.0) generator code, so their geometry differs from the stored bodies (`geometryHash` ≠ the stored one). For
them only the TypeScript C10 mirror was run, and their numbers are not comparable with the stored `result.json` C10
values ([C10_DIAGNOSIS.md](C10_DIAGNOSIS.md)).

## 3. Results per body (default stack, one configuration for all)

One configuration, the default stack with its default options, was run on every body: nothing was tuned per body.
`docs/deformation/benchmarks/c10.json` (`mirror.rows`, 96 rows: 16 bodies × 6 C10 poses) holds every number below.
Mirror numbers, not the gate: the authoritative Blender measurement exists for the three e2e bodies only (all three
24/24 after correction, [C10_DIAGNOSIS.md](C10_DIAGNOSIS.md)).

> Since Stage III Part VI (global stage 4), package X4: Blender's measure covers all sixteen bodies with the default
> stack of Part IV (326 → 378 of 384), in `c10.json` (`blender`), written by
> `npx tsx scripts/blender-validation.mjs --write-c10`
> ([../production/BLENDER_VALIDATION.md](../production/BLENDER_VALIDATION.md)). The table below is the Part III
> record and is unchanged.

| body | C10 checks passing, before → after (of 24) | still failing after | largest correction (mm) | mean corrective time per pose (ms) |
| --- | --- | --- | --- | --- |
| e2e-03-senior-petite | 18 → 24 | — | 14.63 | 2,992 |
| bench-02-petite-slim | 20 → 23 | `walk` edgeMin (0.1836 against the limit 0.1865) | 18.88 | 6,685 |
| bench-07-senior-small-head | 18 → 24 | — | 18.02 | 2,840 |
| bench-03-average-intermediate | 19 → 24 | — | 20.15 | 4,188 |
| ctrl-face-broad-strong | 19 → 24 | — | 20.20 | 3,915 |
| ctrl-face-long-narrow | 24 → 24 | — | 20.17 | 4,112 |
| ctrl-hands-feet-large | 19 → 24 | — | 20.15 | 7,814 |
| bench-04-heavy | 20 → 24 | — | 25.06 | 4,443 |
| bench-05-muscular-female | 23 → 24 | — | 17.94 | 5,436 |
| e2e-01-standard | 18 → 24 | — | 22.17 | 4,999 |
| e2e-01-standard-field | 18 → 24 | — | 22.17 | 5,006 |
| testbed-operator-athletic | 23 → 24 | — | 23.71 | 4,766 |
| testbed-security-heavy | 24 → 24 | — | 23.61 | 5,193 |
| bench-01-athletic-tall | 22 → 24 | — | 24.29 | 5,530 |
| e2e-02-tall-heavy | 20 → 24 | — | 24.74 | 4,308 |
| bench-06-tall-lean-asymmetric | 21 → 23 | `reach` foldedFaces (2 against 0; clavicle.R / spine01) | 22.29 | 7,016 |
| **all 16** | **326 → 382 of 384** | 2, both failing before too | 25.06 | — |

- **No check that passed before fails after**, on any body (0 of 326).
- Both remaining failures were failing before the correction; their causes are in [C10_DIAGNOSIS.md](C10_DIAGNOSIS.md):
  bench-02 `walk` is an armpit edge outside the bones `tension-relax` acts on (widening those bones broke `overhead`
  on the same body and was not adopted); bench-06 `reach` is a fold at the right clavicle.
- **C10 region measures** (shoulders, hips, hands, other; diagnostic, not part of the rule): of 1,536 region measures,
  455 improved, 1,080 unchanged and 1 got worse: e2e-02 `sit`, region "other", edgeMin 0.3290 → 0.3195, an edge at the
  back of the right knee where `skin-contact` separates calf and thigh.
- `tension-relax`'s guard held everywhere (`guardViolations` 0 in all 96 rows). `skin-contact` stopped on
  `no-improving-step` in all 96 rows: it never reports `resolved`, because finger-on-finger pairs remain in every pose
  ([adr/ADR-022-anatomy-and-soft-tissue.md](adr/ADR-022-anatomy-and-soft-tissue.md)).
- The largest correction is in the seated pose on every body, and it is larger on larger and heavier bodies (14.6 mm on
  the smallest body, 25.1 mm on bench-04).
- Timings were taken on a shared 4-vCPU container with other jobs running; they show the spread between bodies, not a
  budget ([PERFORMANCE.md](PERFORMANCE.md)).

## 4. Supported range

"Supported" here means measured: the engine was run on bodies in these ranges with the result above. Outside them it
is NOT VERIFIED, not known to fail.

| parameter | measured range |
| --- | --- |
| height | 1.53 – 1.95 m |
| gender | 0 – 1 |
| muscle | 0.25 – 0.90 |
| weight | 0.10 – 0.90 |
| age | 24 – 74 |
| shoulder half-width | 0.143 – 0.238 m |
| hip half-width | 0.090 – 0.123 m |
| upper arm / thigh | 0.2225 – 0.2935 m / 0.3517 – 0.4938 m |
| left–right asymmetry | 0 and 0.7 (one body) |
| topology and rig | the MakeHuman-based mesh of the generator (13,380 vertices) with its 163-bone rig; every body shares them |

What lies outside: children and very small or very large adults (the correctives' absolute lengths, such as the
contact margin of 0.2 mm and the largest contact depth of 0.06 m, are not scaled with body size); `proportions` other
than 0.5; strong asymmetry; another mesh or another rig.

**Checked on every run since Part IV** (`src/engines/deformation/support.ts`). The table above gives the generator's
inputs. The engine cannot see those, so it measures the body itself: height from the bind mesh, half-widths and limb
lengths between rest bone heads, and asymmetry as the largest relative left–right difference of four limb segments.
`MEASURED_BODY_RANGE` holds the extremes of these measures over the sixteen bodies:

| measure (geometric) | measured range |
| --- | --- |
| `heightM` | 1.5223 – 1.9352 |
| `shoulderHalfWidthM` | 0.1434 – 0.2378 |
| `hipHalfWidthM` | 0.0898 – 0.1229 |
| `upperArmM` | 0.2224 – 0.2932 |
| `thighM` | 0.3505 – 0.4850 |
| `asymmetry` | 0 – 0.0028 |

The generator's asymmetry parameter of 0.7 on one body shows up as 0.0028 in the limbs: it shapes the surface more than
the skeleton. A body outside a bound by more than 0.5 % (rounding of the export) runs, and its run output lists the
measure under `body.outsideMeasuredRange`: NOT VERIFIED, not refused ([OUTPUT_CONTRACT.md](OUTPUT_CONTRACT.md)).

## 5. What the engine detects and reports (§7.2)

| case | detection | report |
| --- | --- | --- |
| a pose-space model trained on another mesh | its topology hash differs from the body's | the run stops: `pose-space model "<name>" was trained on another mesh` |
| a pose-space model trained on the same mesh in another shape (another body, the same body rebuilt) | its bind hash differs from the body's | the run stops: `… was trained on another body shape …; a pose-space model is valid only for the body it was trained on` |
| a pose-space model file that cannot be evaluated (wrong schema or version, missing hashes, wrong shapes) | `poseSpaceModelFromJson()` | the run stops with the reason |
| a pose outside a pose-space model's training range | distance to the nearest training pose above the region's range | per pose `outOfRange` in `deformation.json`; the correction fades to zero there |
| a body whose vertex labels are not bones of its rig | `prepareBody()` | the run stops: `not a bone of the rig` |
| a rig hierarchy that is not a tree (parent out of range or itself, a cycle, duplicate names, wrong array lengths) | `hierarchyProblems()` in `bodySupport()` | the run stops: `deformation: invalid rig hierarchy: …` (Part IV) |
| vertex labels that are not MakeHuman bones (a renamed rig) | `bodySupport()`, `unsupportedReason()` | `skin-contact` and `joint-volume` are refused before any pose is computed: `corrective "skin-contact@2.0.0" cannot run on this body: it groups body parts by MakeHuman bone names, …` (Part IV) |
| none of a corrective's bones dominates a vertex (missing bones) | `unsupportedReason()` | the corrective is refused: `none of its bones (…) dominates any vertex of this body: it would do nothing` (Part IV) |
| extra rig bones that weight no vertex | `bodySupport()` | listed in `body.unknownBones`; the run goes ahead (Part IV) |
| proportions outside the sixteen measured bodies | `bodySupport()` | listed in `body.outsideMeasuredRange` (NOT VERIFIED); the run goes ahead (Part IV) |
| a corrective option of the wrong kind | `resolvedOptions()` | the configuration is refused |
| a guard that could not be held | `tension-relax` | `guardViolations` per pose (0 everywhere measured) |
| contacts left unresolved | `skin-contact` | `pairsAfter` and `stop` per pose |

Tests: "a pose with no correctives is plain skinning, and the bind pose needs no correction" (the two model refusals
and the label refusal) and "a trained model reproduces its training correction, survives a file round trip, and a
model that cannot be evaluated is refused" (`tests/deformation-engine.test.ts`); renamed, missing and extra bones,
invalid hierarchies and unusual proportions (`tests/deformation-support.test.ts`, Part IV).

Observed on real bodies as well: `temporal e2e-02-tall-heavy e2e-01-standard --psd <the e2e-02 model>` (run by
mistake during the temporal measurement, output to a scratch path) completed on e2e-02 and stopped on e2e-01 with
`pose-space model "pose-space.json" was trained on another body shape (bind 5ebb2426148581e305ff157a, this body
7be681666019a535d49f9b4f); a pose-space model is valid only for the body it was trained on`, exit code 1. Both bodies
are on the generator's mesh, so the topology check passed and the bind check refused.

**The only dataset is the pose-space model.** The solver correctives (`tension-relax`, `skin-contact`) carry no data
trained on a body: they compute from each body's own bind shape, so a new body needs nothing retrained. A pose-space
model stores corrections per vertex of the one body it was trained on and is refused for any other body, including
another body of the same mesh. This is why it is a per-body artefact, not a library ([POSE_SPACE.md](POSE_SPACE.md)).

**Not detected in Part III, detected since Part IV.** A rig whose bone names differ from the generator's: in Part III
`tension-relax` then found none of its `bones` and did nothing, without an error (its `activeVertices` was 0), and
`skin-contact` grouped body parts by bone-name patterns, putting every name it did not know into the torso. Both are
now refused with the reason (table above): a required correction never silently does nothing. Supporting another rig
would need a joint mapping into the MakeHuman names; the motion engine validates such a mapping
([motion/README.md](../motion/README.md)) but the deformation engine does not apply one.

## 6. Limitations

- Sixteen bodies, all from one generator, one mesh and one rig. "General-purpose" here means across the generator's
  parameter model, not across meshes.
- The twelve rebuilt bodies were measured with the mirror only; Blender's authoritative C10 covers the three e2e bodies.
  (Part III. Since Stage III Part VI (global stage 4), Blender has measured all sixteen with the default stack:
  [../production/BLENDER_VALIDATION.md](../production/BLENDER_VALIDATION.md).)
- No per-body tuning was done or needed for the 382/384 result; whether it holds outside the ranges above is NOT
  VERIFIED.
- No wrinkle, fold or normal-map detail (geometry or shader); normals are not corrected (§1).
- Muscle and fat distributions enter only through the rest shape: no muscle bulge, no fat or skin sliding
  ([adr/ADR-022-anatomy-and-soft-tissue.md](adr/ADR-022-anatomy-and-soft-tissue.md)).
