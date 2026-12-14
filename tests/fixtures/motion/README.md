# Motion test fixtures

`makehuman-rig.json` (schema `fae.motion.rig-fixture/1`): bone names, parent indices and row-major armature-space rest
matrices (Z up, the character faces −Y, bone local +Y along the bone) of the 163-bone MakeHuman default skeleton as
rebuilt by this repository's body generator for the body `e2e-01-standard`, plus `ground`, the lowest bind-pose vertex
height of that body's mesh (m).

Provenance and licence: the skeleton is MakeHuman's default rig (`mh-default-rig` in
[ASSET_LICENSES.md](../../../docs/character-system/ASSET_LICENSES.md)), released as CC0-1.0; the joint positions come
from our own procedural body proportions. No mesh, weights or textures are included. Regenerate it from a local rig
export (`npm run deformation -- export e2e-01-standard`) if the generator changes; tests only rely on the bone
names, the hierarchy and plausible human proportions.

`e2e-02-tall-heavy-rig.json` and `e2e-03-senior-petite-rig.json` (same schema) are the same skeleton rebuilt for the
end-to-end bodies `e2e-02-tall-heavy` and `e2e-03-senior-petite`, with their own `ground`. They let the reference cup
scenario run on three body types without a local rig export (`tests/motion-grasp-bodies.test.ts`, loaded
through `RIG_FIXTURES` in `tests/motion-fixture.ts`; the other tests use the e2e-01 file). Same provenance,
licence and content: bone names, parents and rest matrices only. All three files are written the same way: from the
rig export written by `npm run deformation -- export <character dir>` (output/_deformation/<body>/rig/), rest matrices and `ground` rounded to 6 decimals, written as
compact JSON; done this way, the e2e-01 file was reproduced byte for byte when the other two were added.
