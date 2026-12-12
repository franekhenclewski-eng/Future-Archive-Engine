# Character detail (Stage III Part V)

The opt-in `character-detail` engine (`src/engines/character-detail/`): appearance detail for generated characters,
decided per component from coverage and visibility, with facial, eye, oral and hair validation. Validation only;
renderer integration is Part VI. Engine page: [engines/character-detail.md](../engines/character-detail.md).

- [CARRYOVER.md](CARRYOVER.md): what Parts I–IV left open, the class of each item, what Part V did with it.
- H1 and the safe boundary that keeps corrective deformation out of this engine's inputs:
  [deformation/TEMPORAL.md §9](../deformation/TEMPORAL.md), [ADR-028](../deformation/adr/ADR-028-volumetric-contact-and-safe-boundary.md).

## Run modes

`FAE_CHARACTER_DETAIL` = `disabled` (default) | `preview` | `validation`. `production-opt-in` is refused while no
production stage consumes the engine, and every mode but `disabled` is refused for ARCHIVE 001–003
(`src/engines/character-detail/modes.ts`).

## Head export

`blender -b --factory-startup <dressed.blend> --python src/engines/character-detail/blender/head_export.py -- x <out.json>`
writes `fae.character-detail.head-export/1`: the posed head skin, teeth, tongue, eyes, brows, lashes, hair and helmet
geometry for a list of jaw and gaze states, the bone frames, and a ray-cast visibility measurement per view (the ground
truth for the visibility model). Output under `output/_detail/head/` (not committed).
