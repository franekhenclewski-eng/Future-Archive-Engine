# ADR-011. Layer order: stated relations, then classes, never mesh positions

**Status.** Accepted for the physics engine (opt-in; disabled by default; no production stage uses it).

## Context

- An inner garment showing through the outer one is part of the internal Stage 2 (global stage 3) C5 failure (S3-3): on
  e2e-02 in `sit`, the handover lists 124 vertices and 36.8 mm
  ([STAGE2_HANDOVER_RECONCILIATION.md](../STAGE2_HANDOVER_RECONCILIATION.md)).
- Where a skinned garment lies in a pose says nothing reliable about which garment is meant to be inside: the defect
  is exactly that the inner one has come out.
- The internal Stage 2 fit report states, for each item, the items under it (`under`). Its layers are only `base`, `mid`
  and `outer`.
- Garment fit is solved one garment at a time ([ADR-010](ADR-010-garment-fit.md)), so it needs an order.

## Decision

1. **Layer classes**, innermost first: base, underwear, t-shirt, shirt, trousers, sweater, jacket, coat,
   outer-protective, accessory (`LAYER_CLASSES`, `src/engines/physics/garment/contracts.ts`).
2. **An explicit relation wins.** A relation that goes against the two classes is used and reported
   (`class-contradiction`).
3. **Classes fill the gaps.** For an overlapping pair with no relation, the lower class is inner.
4. **No guessing.** Two overlapping garments of the same class with no relation are refused (`ambiguous-order`).
   Cycles, contradicting relations and unknown garments are reported (`cycle`, `unknown-garment`).
5. **Never from mesh positions.** The planner (`resolveLayers()`, `src/engines/physics/garment/layers.ts`) does not
   look at geometry.
6. **The order is deterministic:** topological order of the relations, ties by class rank, then by id.
7. **The outer layer yields by default** (`priority: outer-yields`); `inner-yields` and `shared` exist. A relation can
   be masked (`collide: false`), given an extra gap (`gapM`) or limited to body regions (`regions`).
8. **Internal Stage 2 mapping.** `under` lists become explicit relations; layers map `base` → base, `mid` → shirt,
   `outer` → jacket (`STAGE2_LAYER`).

Details: [MULTI_LAYER_CLOTHING.md](../MULTI_LAYER_CLOTHING.md).

## Evidence

- Tests in `tests/physics-garment.test.ts`, describe 'layers': 'orders garments by explicit relations and by class,
  never by where the meshes are'; 'refuses to guess: two garments of one class with no relation, a cycle, an unknown
  garment'; 'takes the order of the dressed character from its stated relations'; 'removes it: the jacket is raised
  over the shirt and the shirt over the skin'.
- e2e-02, check `female_sportsuit01.under.male_worksuit01.<pose>`
  ([garment-regressions.json](../benchmarks/garment-regressions.json)): over the 2 % limit in stand (2.42 %), sit
  (6.92 %) and present (2.01 %) as exported; after the fit in no pose (sit 0.83 %; 2.07 % with fit 1.0.0). Test:
  `tests/physics-garment-regressions.test.ts`, 'inner layer through outer on e2e-02: over the limit in stand, sit and
  present as handed over, in no pose after'.
- The Part II measurement of the exported `sit` pose counts 117 of 1691 inner vertices, deepest 36.80 mm, against the
  handover's 124 vertices; the two counts are not reconciled here.
- Four of the five real characters report one `class-contradiction`: the shoes (internal Stage 2 `outer`, class jacket)
  are stated under a suit of class shirt or base. The explicit relation is used. Every shoe layer check is 0 % before
  and after. e2e-01-helmet reports none: its suit and its shoes are both class jacket.

## Consequences

- Every new garment source must state its relations or give classes that order it. A same-class overlap stops with
  an issue instead of a guess.
- The three internal Stage 2 layers use three of the ten classes. The shoe contradiction is reported on every
  internal Stage 2 character that wears a lower-class suit; it is cosmetic and changes no position.
- `inner-yields`, `shared`, `collide: false`, `gapM` and relation `regions` each have a solve of their own in
  `tests/physics-garment.test.ts` ('the options of a layer relation and of a body region'). No real character uses them.
- Layer order is decided before the solve. It cannot make room in a confined zone: in e2e-02 `sit` the body leaves less
  than the two layers need, and that is reported (G04).
- C5, which includes the layer check, remains an internal Stage 2 technical failure. Its limits are unchanged.

## Revisit when

- the character engine states layer classes or relations for its garments directly (no internal Stage 2 mapping);
- a character wears overlapping garments of one class, or more than two cloth layers;
- a garment needs to be inside another in one region and outside it in another. One pair has one direction: a
  second, opposite relation is reported as a `cycle`;
- `inner-yields` or `shared` is needed on a real character.
