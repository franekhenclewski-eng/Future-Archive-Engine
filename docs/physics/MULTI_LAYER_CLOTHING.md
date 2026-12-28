# Multi-layer clothing (Stage III Part II)

Stage III Part II is work inside global stage 4.

How the garment engine keeps an inner garment inside the one over it. The layer order comes from stated relations,
never from where the meshes are. The fit that uses it is described in
[BODY_GARMENT_COLLISION.md](BODY_GARMENT_COLLISION.md); the decision is
[adr/ADR-011-layer-order.md](adr/ADR-011-layer-order.md).

**Status.** Implemented and opt-in (disabled by default, [FEATURE_FLAGS.md](FEATURE_FLAGS.md)). Measured on one
real two-layer character (e2e-02). After the fit the inner layer stays within the unchanged C5 limit in all seven poses.
The worst is `sit`, 0.71 % of at most 2 %.

## Layer classes and relations

`src/engines/physics/garment/contracts.ts`.

**Layer classes** (`LAYER_CLASSES`), innermost first:

base, underwear, t-shirt, shirt, trousers, sweater, jacket, coat, outer-protective, accessory.

**Layer relation** (`LayerRelationSchema`):

| field | default | meaning |
| --- | --- | --- |
| `inner`, `outer` | — | the two garment ids |
| `collide` | true | false: the two never collide (a mask) |
| `gapM` | 0 | extra gap between the two mid-surfaces beyond the two half thicknesses, m |
| `priority` | `outer-yields` | who gives way: `outer-yields`, `inner-yields` or `shared` |
| `regions` | all | body regions the relation applies to |
| `source` | `explicit` | `explicit` or `layer-class` |

**Internal Stage 2 (global stage 3) garments.** A dressed export carries each item's `under` list from the
internal Stage 2 fit report. `dressedRelations()` (`src/engines/physics/garment/dressed-solve.ts`) turns each entry into
an explicit relation. The internal Stage 2 layers map to classes `base` → base, `mid` → shirt, `outer` → jacket
(`STAGE2_LAYER`). Shoes are rigid in the fit: they are not moved, and the garments over them are kept above them.

## The order planner

`resolveLayers()` in `src/engines/physics/garment/layers.ts` returns the relations, the order (innermost first) and
the issues it found.

1. **Explicit relations first.** Each is checked:
   - a garment that is not worn: issue `unknown-garment`, relation dropped;
   - a garment under itself, or two relations that contradict each other: issue `cycle`, relation dropped;
   - a relation against the two layer classes: issue `class-contradiction`, **the explicit relation is used**.
2. **Classes for the remaining overlapping pairs.** The lower class rank is inner (`source: layer-class`). Two
   garments of the **same class** with no relation are refused (issue `ambiguous-order`). The planner does not guess.
3. **Order.** A topological order of the relations; ties go by class rank, then by id. A cycle is reported and the
   garments in it are appended in id order.

Which pairs need an order is the caller's choice (`overlaps`; default: every pair). The dressed path passes only the
pairs that have an explicit relation, so no class relation is added there.

Tests: `tests/physics-garment.test.ts`, describe 'layers':

- 'orders garments by explicit relations and by class, never by where the meshes are';
- 'refuses to guess: two garments of one class with no relation, a cycle, an unknown garment';
- 'takes the order of the dressed character from its stated relations'.

## Layer bounds in the fit

The fit (`src/engines/physics/garment/fit.ts`) works on one height per particle, along its own skin's normal. Layers
add bounds to those heights.

- **Gap.** Between an inner and an outer garment the mid-surfaces keep (inner thickness + outer thickness) / 2 +
  `gapM`.
- **`layerBounds`** (lower bounds of the outer garment). A ray along each outer particle's normal, reaching
  `layerReach` (0.02 m) beyond the particle, finds the outermost crossing of the inner garment. If the particle is
  less than the gap above it, its lower bound is raised by the missing distance times the relation's share (1 for
  `outer-yields`, 0.5 in the first pass for `shared`, 0 for `inner-yields`). Only inner faces over the same skin
  count: near in the bind pose and facing the same way in this pose. A sleeve and the side of a jacket that meet in
  the armpit are not layers of each other; the room between arm and trunk is shared by the gap bound instead.
- **`layerFaces`** (coarse faces). A particle of the inner garment can stand through a face of the outer garment
  whose particles are all above it. The face's particles are raised by what is missing, up to `layerPokeReach`
  (0.006 m) plus the gap.
- **`layerCeilings`** (upper bounds of the inner garment). Where the outer layer could not rise far enough (no room,
  or no priority), the inner layer gives way down to its own lower bound. This runs outermost first. For relations
  that are not `outer-yields`, the outer layers are then settled again and the ceilings applied once more.
- **Solve order.** Innermost garment first. In each garment the body alone is settled first, then layers and body
  together, so the room between body parts is fixed before a layer asks for more.
- **No room.** Where two body parts leave less room than the layers need, every garment is placed by its rank in
  the order over the room there is: height = gap × rank / (2 × number of solved garments + 1). The particle is
  reported as `confined` or `body-overlap` (G04, experimental).

### Tests on synthetic geometry

`tests/physics-garment.test.ts`, describe 'layers' (a shirt under a jacket on a synthetic torso and arm):

| test | what it shows |
| --- | --- |
| 'reproduces the defect: the shirt stands through the jacket beyond the gate' | the layer check fails before the fit |
| 'removes it: the jacket is raised over the shirt and the shirt over the skin' | layer check 0 after; every covered shirt vertex under the jacket |
| 'where an arm leaves less room than the cloth needs, the cloth stays out of both and the zone is reported' | gap bounds; no particle inside arm or torso; no false contact on a lone sheet |
| 'a collar-like edge and a cuff-like edge: the open ends of both layers end up in order' | open edges of both layers outside the skin |

The options of a relation, each with a solve of its own (describe 'the options of a layer relation and of a body
region'): 'priority: the layer that yields is the one that moves, and shared moves both'; 'collide false: the two pass
through each other, and the check says so'; 'regions: the relation holds where it is stated, and only there'; 'gapM: the
layers keep the stated room between them'; 'three layers: a coat over the jacket over the shirt, each over the one below
it'.

## Results on e2e-02

e2e-02 wears female_sportsuit01 (class base, material stretch) under male_worksuit01 (class jacket, material
technical), with shoes02. Source: [garment-regressions.json](benchmarks/garment-regressions.json), check
`female_sportsuit01.under.male_worksuit01.<pose>` in `runs[].poses[].c5`, vertex counts in
`contact.before/after.male_worksuit01.layerPoke.female_sportsuit01`. The limit is the internal Stage 2 C5 limit,
unchanged: at most 2 % of the 1691 covered inner vertices beyond 2 mm.

| pose | as exported | after the fit | status after |
| --- | --- | --- | --- |
| bind | 0 % (0 vertices) | 0 % | pass |
| stand | **2.42 %** (41, deepest 30.65 mm) | 0.24 % (4, 30.76 mm) | pass |
| walk | 1.95 % (33, 34.48 mm) | 0.18 % (3, 13.09 mm) | pass |
| sit | **6.92 %** (117, 36.80 mm) | 0.71 % (12, 33.54 mm) | pass |
| reach | 1.06 % (18, 17.73 mm) | 0.18 % (3, 16.90 mm) | pass |
| overhead | 1.30 % (22, 17.73 mm) | 0.06 % (1, 14.84 mm) | pass |
| present | **2.01 %** (34, 18.34 mm) | 0.30 % (5, 15.29 mm) | pass |

- **As exported**, the inner layer is over the limit in stand, sit and present. **After the fit**, in no pose. Test:
  `tests/physics-garment-regressions.test.ts`, 'inner layer through outer on e2e-02: over the limit in stand, sit and
  present as handed over, in no pose after'.
- **Sit** failed with fit 1.0.0 (2.07 %). The last step of fit 1.1.0 parts the folded sheets around the hip
  ([BODY_GARMENT_COLLISION.md](BODY_GARMENT_COLLISION.md)). The thigh folded against the trunk still leaves less room
  than the two layers' thicknesses: G04 reports 13 confined particles in that pose, 1 of them where the two body parts
  overlap, the deepest 0.89 mm under the skin.
- **Fewer vertices, not always shallower ones.** The counts fall in every pose; the deepest vertex that remains is about
  as deep as before in sit and stand (36.80 → 33.54 mm; 30.65 → 30.76 mm).
- **Skin through either suit.** The skin checks of e2e-02 also improve; for example `female_sportsuit01.sit.pokeThrough`
  15.22 % → 0 %. See [BODY_GARMENT_COLLISION.md](BODY_GARMENT_COLLISION.md).

The internal Stage 2 handover lists this case as 124 vertices, 36.8 mm in sit
([STAGE2_HANDOVER_RECONCILIATION.md](STAGE2_HANDOVER_RECONCILIATION.md)). The Part II measurement of the exported
`sit` pose counts 117 of 1691 vertices, deepest 36.80 mm. This document does not reconcile the two counts.

A re-run test ('two layers and the collar: every check passes in all seven poses, same states as the committed
measurement') compares a new solve with the committed state hashes. It needs `output/_physics/dressed/e2e-02.json` and is
SKIPPED without it, for example in CI. A skipped test is not a pass.

The contact sheet ([part6-garment-contact-sheet.jpg](part6-garment-contact-sheet.jpg), third row) shows e2e-02 `sit`
before and after; violet markers are inner layer through outer.

## Layer issues on the real characters

`runs[].system.layerIssues` in garment-regressions.json:

| character | layer order (innermost first) | issues |
| --- | --- | --- |
| e2e-01, e2e-01-field | shoes01, male_casualsuit02 | 1 class-contradiction |
| e2e-01-helmet | shoes02, male_worksuit01 | none |
| e2e-02 | shoes02, female_sportsuit01, male_worksuit01 | 1 class-contradiction |
| e2e-03 | shoes06, female_casualsuit01 | 1 class-contradiction |

The contradiction is always the shoes. They are internal Stage 2 layer `outer`, mapped to class jacket, and the fit
report states them under a suit of a lower class (shirt or base). The explicit relation is used; the issue is reported,
not hidden. It changes no position. Every `shoes*.under.*` C5 check is 0 % before and after in all poses.

e2e-01-helmet reports no issue. Its suit, male_worksuit01, has material technical, which the dressed path gives to
internal Stage 2 layer `outer` (`STAGE2_LAYER_MATERIAL`), so its class is jacket, the same class as its shoes. The
planner reports `class-contradiction` only when the inner garment's class ranks above the outer one's (`layers.ts`).

## Limitations

- **Sideways motion only where a defect is counted.** A layer moves along its own skin's normal. Only the last step of
  the fit moves it sideways, to clear what the measurement still counts.
- **Confined zones** are placed in order and reported, not solved. The room comes from the body's shape in the pose.
- **Thickness does not compress.** Layers keep their full thicknesses, however hard the body presses them together.
- **Excessive separation** between two layers is not measured. No QC check looks for an outer layer that floats too
  far off the inner one.
- **Seams.** No seam or boundary constraint is implemented. Open edges are tested on synthetic geometry only: the hem
  test in [BODY_GARMENT_COLLISION.md](BODY_GARMENT_COLLISION.md) and the collar-like and cuff-like edge test above.
- **Self-collision.** A fold over a fold of the same garment is not simulated (DEFERRED; it needs a dynamic garment
  solve, not scheduled in a Part).
- **Internal Stage 2 classes are coarse.** Three internal Stage 2 layers map to three of the ten classes.

## Not verified

| item | status |
| --- | --- |
| More than two cloth layers on a real character | NOT VERIFIED: no such export; three layers are tested on synthetic geometry |
| `inner-yields`, `shared`, `collide` false, `regions` and `gapM` on a real character | NOT VERIFIED: the exports state none of them; each is tested on synthetic geometry |
| Classes other than base, shirt and jacket on a real character | NOT VERIFIED: the internal Stage 2 exports only use those |
| Inner layer through outer in a renderer | NOT VERIFIED: no renderer consumes the result (Part VI) |

**Internal Stage 2 boundaries.** The layer check is part of C5, which remains an internal Stage 2 technical failure; its
limits are unchanged. Internal Stage 2 is not accepted and not frozen; C7, C11 and C15 are not accepted. Not all
internal Stage 2 gates pass.
