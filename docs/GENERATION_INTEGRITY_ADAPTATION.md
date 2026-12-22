# Generation integrity and adaptation

Internal Stage 2 Part III (global stage 3). The rules every generator in FAE follows, and how a generator adapts when
a request cannot be met as asked. Shared record and graph:
[UNIVERSAL_GENERATION_ARCHITECTURE.md](UNIVERSAL_GENERATION_ARCHITECTURE.md).

## Rules

1. **Never invent a physical value.** Every number that stands for something physical is measured, specified by
   the spec, taken from the literature with a reference, or an estimate that states its basis and that it is an
   estimate. `PhysicalValue` (`src/core/generation/artifact.ts`) carries `source` and `basis`. `artifactIssues`
   refuses a value without a unit or a basis, and `estimates()` lists the estimates for a report.
2. **Measure what was made, not what was asked.** Gates run on the generated output (built geometry, fitted
   garment, solved hand), never on the request.
3. **Thresholds are not tuned to pass.** A gate's limit lives in one place. When a result fails, the failure is
   reported with its measurements and the limit stays. Internal Stage 2 Part III changed no existing limit. The
   appearance and grasp gates are new and say they are estimates.
4. **Refuse rather than guess.** An invalid request is refused with a reason (validators, `appearanceIssues`, grasp
   feasibility). It is never silently corrected.
5. **Adapt in the open.** When a generator changes something to make a result possible, the change is recorded in
   the result (below).
6. **The anatomy is never changed downstream.** Appearance and grasp adapt to the body. The appearance stage
   refuses to run if the rebuilt body's hash differs.

## Where the physical values come from today

| Values | Source | Where |
|---|---|---|
| body measurements (stature, girths, lengths) | **measured** on the built mesh; targets **specified** by the spec | body generator, C1 |
| proportion foundation table | **measured** on the CC0 MakeHuman base mesh as built (`fae-anthro@1.0.0`); the spread (CV) and plausibility ranges are **engineering estimates**, not a survey | `anthropometry.ts` |
| skin scattering radii, skin IOR | **literature** (Jensen et al. 2001; Tuchin) | `SKIN_OPTICS` |
| skin subsurface weight, roughness | **estimate**, basis stated, to be reviewed on renders | `SKIN_OPTICS` |
| garment layer clearances | **estimate** from fabric thickness | `LAYER_CLEARANCE` |
| object masses | **design value** or **estimate**, per object (`massSource`) | `interaction-objects.ts` |
| grasp aperture and load limits | **engineering estimate**, relative to hand length | `GRASP_LIMITS` (props.ts) |
| hand dimensions | **measured** on the generated hand, or the reference hand (0.19 m, mean adult) | `handFromMeasurements`, `REFERENCE_HAND` |
| light falloff, exposure, lens ranges | **specified** contracts (internal Stage 1, global stage 1) | `src/core/look/*`, `style.ts` |
| loudness targets | **specified** delivery standard | `style.ts`, audio QC |

Masses and grasp limits are plain fields with a source string rather than `PhysicalValue` records. Converting them is
mechanical and is listed in the roadmap; the information is already there.

## Integrity by area

### Model integrity

| Gate | What | Status |
|---|---|---|
| C1 | built proportions within tolerance of the request and in adult ranges | in use |
| C4 | mesh integrity against the unproportioned body: degenerate, flipped and non-manifold faces, loose vertices, edge stretch, normal turn, new self-intersections, new skin intersections of the head proxies | in use |
| C10 | pose compatibility in six poses (edge stretch, new intersections) | in use; contact failures remain (global stage 4) |
| appearance | layer resolve, skin and layer poke-through per pose, hair coverage and clipping | experimental, opt-in |
| asset validation | safe import, licence, hashes | in use for the appearance stage |

### Scene integrity

- **Ground contact:** local ground-height validation and the floor table of the sets, compared with the drawn ground ([FOOT_CONTACT.md](FOOT_CONTACT.md)).
- **Shot QC:** classifies frame defects (hard failure, measurable anomaly, artistic, intentional) and changes nothing.
- **Renderer parity:** checks between Three.js and Cycles (internal Stage 1).
- **Not checked:** character–set collision and prop placement against set geometry.

### Physics integrity

- **No simulation exists.** Grips are static. The grasp engine checks:
  - penetration;
  - contact count;
  - opposition;
  - support under the load;
  - forbidden zones;
  - controls.
  Load limits per grasp class are estimates.
- **Masses are sourced but not simulated.** Nothing falls, slides or collides dynamically.

### Animation integrity

- **Foot contact:** the feet stand on planned footprints and the drawn feet of every shot are measured; a film over a limit
  fails QC ([FOOT_CONTACT.md](FOOT_CONTACT.md)).
- **Reach and posture:** reach validation by pose; the seated and lean poses.
- **Posture:** kept separate from anatomy ([character-system/POSTURE_SYSTEM.md](character-system/POSTURE_SYSTEM.md)).
- **Generated bodies:** motion for them and grasp approach and release are not built (global stage 4).

### Production integrity

- **QC and the acceptance gate:** production QC, the acceptance gate (A–J) and approvals recorded in
  `production.json`.
- **Generated characters:** a generated body in a production is limited to its approved spec field (internal Stage 2
  Part II). Appearance items are not reachable from a spec, and the asset registry's `availableForProduction`
  excludes them.

## Adaptation: what generators change, and how they record it

| Generator | Adaptation | Recorded as |
|---|---|---|
| body | face targets reduced where they make the surface cut through itself | `warnings`, `surfaceTargets.resolved` (requested vs built) |
| body | rest-weight smoothing (generator 1.3.0) | generator version; C10 measured before and after ([C10_DEFORMATION_IMPROVEMENTS.md](character-system/C10_DEFORMATION_IMPROVEMENTS.md)) |
| appearance | vertices moved out to the layer clearance | `layerResolve` before/after, count, largest move |
| appearance | inner shells and lower layers pressed under the outer one; hair under the hat | `selfLayer`, `compressedUnder` |
| appearance | skin a garment hides is masked, not deleted | mask per item; body hash unchanged |
| grasp | another plan when the first is infeasible or implausible | `rejected[]` with reasons; `verdict` |
| grasp | fingers closed until contact, with a search for pinches | per-digit contact and gap |

None of these lowers a gate. A result that only passes after an adaptation still reports the measurements of the
adapted output, and the adaptation itself is visible.

## Not done

- **Most domains have no `PhysicalValue` records.** Only skin optics and layer clearances use the record today.
- **No cross-domain gate.** A grip checked against a dressed hand (a glove's thickness) or a garment against a prop
  has no gate yet.
- **No automatic approval.** Steps 9–11 of the lifecycle stay with people.
