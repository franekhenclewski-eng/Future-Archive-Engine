# Asset validation and safe import

Internal Stage 2 Part III (global stage 3). What an external asset must satisfy before Blender touches it, and what FAE
refuses to do with it. Code: `src/engines/character/system/asset-import.ts` (pure readers), `src/pipeline/appearance.ts`
(`validateAppearanceAssets`), `asset-registry.ts` (`registryIssues`), `assets.ts` (`assetPolicyIssues`). Tests:
`tests/appearance.test.ts`, `tests/asset-registry.test.ts`.

## Rule

External assets are data. Nothing in an asset is executed, evaluated, imported as a script, or followed outside the
asset's own directory. FAE parses every file with its own reader, accepts only the keys it uses, and lists what it
ignored. A validation error stops the run before Blender starts.

## Per format

| Format | Read | Refused (error) | Ignored and listed |
|---|---|---|---|
| `.mhclo` (proxy fitting) | header keys from a fixed list; vertex table (3 indices + 3 weights + 3 offsets, or 1 index); `x/y/z_scale`; `delete_verts` | `obj_file` or `material` that is not a plain name in the asset's directory (`../materials/<name>` is the one allowed form); a base-vertex index out of range; a non-numeric weight or offset; a vertex line with the wrong field count; missing scales; no fitted vertices; no licence statement | unknown keys (warning); `weights`, `vertexboneweights_file` (weights come from the skin); `delete_verts` is applied only as a render mask |
| `.mhmat` (material) | name, tag, diffuse and normal texture names, colours, opacity, transparency | a texture name that is not a plain file name; no licence statement | `shader`, `shaderParam`, `shaderConfig`, `shaderDefine` (GLSL programs of MakeHuman's viewer) |
| `.obj` (geometry) | `v`, `vt`, `vn`, `f`, `g`, `o`, `s`, `usemtl` | faces with fewer than 3 vertices or an index out of range; no geometry | `mtllib` (materials come from the mhmat); unknown lines (warning) |
| `.mhclo` + `.obj` | — | the fitting lists a different vertex count than the mesh (`crossCheck`) | — |
| any path | — | a path that is absolute, has `..`, a backslash, a drive letter or characters outside `[A-Za-z0-9_.-]` (`isContainedPath`); a missing file | — |

Information findings that are not errors:

- **Non-convex fitting:** the number of fitted vertices with a negative barycentric weight (`nonConvex`). Such
  vertices are fitted on the final body, never moved by blended bone transforms ([CLOTHING_FIT_SYSTEM.md](CLOTHING_FIT_SYSTEM.md)).
- **`delete_verts`:** how many base-mesh vertices it lists, helper vertices included (indices are bounded by the
  base mesh, as the fitting's are); the render mask hides only the body vertices among them.

## Licence

`licenceOf(text)` looks for a CC0 statement in the first 40 lines of every `.mhclo` and `.mhmat`. All MakeHuman
system assets carry "explicitly released as CC0". A file without a statement FAE can verify is refused, whatever the
manifest says about the pack. The pack record itself must pass `assetPolicyIssues`:

- an accepted SPDX licence;
- commercial use confirmed;
- licence evidence;
- pinned files with sha256.

## Fingerprints and provenance

Each validated file is hashed (sha256) and recorded per item in the result's `report.json`, together with the
licence found and the lines ignored ([ASSET_PROVENANCE.md](ASSET_PROVENANCE.md)). The download script checks the
same hashes before writing a file to the cache.

## Geometry, scale and attachment checks

These run in Blender, after the safe-import step, and are reported per item:

- **Scale and orientation.** MakeHuman proxies are in the base mesh's units and axes by construction (offsets scaled
  by reference distances on the body). The fitted result is checked against the body: `layerResolve` reports what is
  inside or too close and the largest move. A proxy far from the body is not gated automatically; the distances in
  CLOTHING_FIT_SYSTEM.md were measured with a one-off script, and the views are looked at.
- **Topology.** Face indices in range (`validateObj`). Connected shells are counted (`selfLayer.shells`) and one
  inside another is handled.
- **Weights.** Every garment vertex gets four bone weights from the skin under it, normalised. The check is the
  per-pose measures.
- **Materials.** The diffuse texture must exist. The material is built from the mhmat's colour and texture names
  only.
- **Attachment points.** The sockets for props and accessories are on the outermost surface
  ([SKIN_FACIAL_APPEARANCE.md](SKIN_FACIAL_APPEARANCE.md)).

## Results on the pinned pack (2026-12-07)

All 15 catalog items were validated together:

- 68 files hashed;
- 0 errors, 0 warnings, 41 information findings:
  - 15 × shader lines ignored (144 lines in all);
  - 15 × non-convex fitting count;
  - 8 × `delete_verts` used as a render mask;
  - 3 × `vertexboneweights_file` not used.

Registry: 27 records, 0 errors, 3 duplicate-content notices ([ASSET_ADAPTER_ARCHITECTURE.md](ASSET_ADAPTER_ARCHITECTURE.md)).

Adversarial cases are covered by unit tests on crafted text:

- a path with `..`;
- an absolute path;
- a material outside the directory;
- out-of-range indices;
- a missing licence;
- a shader line;
- `mtllib`;
- a mismatched vertex count.

## Not covered

- **Other formats.** FBX, glTF, USD and `.blend` from third parties have no FAE reader. They would need one before
  being accepted. A `.blend` would also need opening with scripts disabled. See
  [COMPATIBILITY_MATRIX.md](COMPATIBILITY_MATRIX.md).
- **Images are not decoded by FAE.** PNG textures are hashed and loaded by Blender's image reader. A malformed
  image is Blender's to reject.
- **Licence detection reads CC0 only.** Other licences need a licence file committed next to the asset and an owner
  review (ASSET_STRATEGY.md).
