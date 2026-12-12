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
