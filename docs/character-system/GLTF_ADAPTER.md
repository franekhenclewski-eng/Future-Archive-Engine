# glTF adapter and third-party format priority

Internal Stage 2 Part IV (global stage 3). Code: `src/engines/character/system/gltf-import.ts` (reader 1.0.1,
`GLTF_READER_VERSION`; pure), CLI `npx tsx src/cli/character.ts gltf <file>`. Tests: `tests/gltf-import.test.ts`.
Adapter architecture: [ASSET_ADAPTER_ARCHITECTURE.md](ASSET_ADAPTER_ARCHITECTURE.md). Licences:
[ASSET_LICENSES.md](ASSET_LICENSES.md).

## Priority of readers

Ranked by value to FAE and by risk:

| Rank | Format | Decision | Why |
| --- | --- | --- | --- |
| 1 | glTF 2.0 / GLB | **implemented (reader 1.0.1)** | What free libraries publish most (Khronos samples, CC0 kits such as Quaternius). Read natively by both renderers. Pure data (JSON and buffers): nothing executes. |
| 2 | FBX | not implemented | Proprietary binary with no public specification. Blender's importer is reverse-engineered. Skinning and unit conventions vary by exporter. Conversion to glTF in Blender is the recommended path when an asset only exists as FBX; that conversion is a Blender job, not a reader. |
| 3 | USD / USDZ | not implemented | Composition can reference other layers and assets (arcs, payloads), so "reading a file" means resolving a graph of files. Plug-ins can run. Worth it later for scene assembly, not for single assets. |
| 4 | third-party `.blend` | refused | A `.blend` can carry Python that runs on open (auto-run is off in FAE's Blender calls, but the risk is not worth it). FAE's own `.blend` files are written by FAE and are not third-party. |

OBJ and MakeHuman proxies already have readers (`asset-import.ts`).

## What the glTF reader checks

It runs without Blender and without fetching or executing anything:

- **Container.** GLB magic, version 2, JSON chunk and optional BIN chunk, or a `.gltf` JSON text.
- **References.** A URI may only be a plain file name next to the asset, or a base64 `data:` URI. `http(s):`, `file:`,
  absolute paths and `..` are errors. External files are listed in `externalFiles`. They are not opened by the reader:
  the caller fingerprints them, as for any import. `character gltf` fingerprints each one that is a regular file
  (sha256); a link to a regular file counts as one. One that is missing, that is not a regular file (a directory of
  that name, a socket, a FIFO, a device), or that cannot be read (a file without read permission), is an error finding
  with the reason, and the asset is refused (exit 1). Such a directory used to end the command with an `EISDIR` stack
  trace and no report, a FIFO of that name was read without end, and a link to a device was read as a file
  (`/dev/zero` without end).
- **Extensions.**
  - `extensionsRequired` that FAE cannot honour: the asset is refused.
  - Extensions one renderer drops or approximates: a warning per extension, so nothing is lost silently
    (`GLTF_PARTIAL_EXTENSIONS`).
  - Unknown extensions: a warning.
- **JSON types (reader 1.0.1).** Values are checked, never coerced. Every top-level list the reader reads must be an
  array, and each member of a list of objects (`buffers`, `images`, `bufferViews`, `accessors`, `meshes` and their
  `primitives`, `materials`, `nodes`, `skins`) a JSON object. A `uri`, an `extensionsUsed` or `extensionsRequired`
  entry and `asset.generator` must be strings, and a buffer's `byteLength` a number. A buffer view's `buffer` and
  `byteLength` must be non-negative integers, and so must its `byteOffset` and `byteStride` when present. An
  accessor's `count` must be a non-negative integer, and so must its `bufferView` and `byteOffset` when present; its
  `componentType` must be a number and its `type` a string, and `POSITION` and `indices` must be accessor indices. A
  wrong type is an error finding that names the member, and the asset is refused. Reader 1.0.0 coerced such values: a
  numeric, null or one-element-array `uri` became a file name, a string `extensionsRequired` was read as empty (so a
  required extension got past the refusal), `"0"` or `[0]` worked as an index, and a missing `byteLength` or `count`
  let every bounds check pass. For the 352 GLB and glTF files under `output/`, `assets/` and `tests/` on the
  development container, `readGltf` gives the same result as reader 1.0.0. Some values that cannot be converted at all
  (a JSON object whose `toString` and `valueOf` members are not functions, for example as a primitive `mode`, an image
  `mimeType` or a node `scale` entry) still make `readGltf` throw; `character gltf` reports that as an error finding
  (exit 1) instead of a stack trace.
- **Bounds.** Every buffer view and accessor is checked against its buffer, so nothing reads past the end. An
  accessor's bytes are counted with its buffer view's `byteStride` only when the stride is one glTF 2.0 allows: a
  multiple of 4 from 4 to 252 and at most the view's `byteLength` (specification, "Buffer Views", and
  `bufferView.schema.json`), and at least the element size of the accessor that reads through the view ("Accessing
  Data from Buffer Views"). Any other stride is an error finding and the asset is refused. Before this check, any
  non-negative integer was used as the stride. With `byteStride: 0`, or a stride shorter than the element, the reader
  counted fewer bytes than a loader reads (Three.js reads a stride of 0 as tightly packed), so an accessor that reads
  past its buffer view was accepted. A stride longer than its view was accepted for a single element, and Three.js
  reads `count × byteStride` bytes, past the view.
- **Summary.**
  - geometry (meshes, primitives, vertices, triangles);
  - skins (joints, maximum influences);
  - morph targets and animations;
  - materials with the features each uses;
  - images and their source;
  - bounding box and height.
- **Units.** glTF is metres and +Y up by specification. FAE converts +Y up to +Z up. An object whose height is not
  plausible in metres is reported as a likely centimetre export (100× too tall).

## Test on real CC0 assets

Historical: run with reader 1.0.0 in internal Stage 2 Part IV. Three assets from the Khronos glTF-Sample-Assets
repository were used. Each licence was read from the model's `metadata.json`; only CC0-1.0 models were used. They were
downloaded into a scratch directory and are not committed (the reader needs no asset in git).

| Asset (licence) | Container | Result | Findings |
| --- | --- | --- | --- |
| SheenChair (CC0-1.0, Eric Chadwick) | GLB, 4.1 MB | accepted | 4 meshes, 22 459 vertices, 39 936 triangles; height 0.686 m (metres). Extensions: `KHR_texture_transform`, `KHR_materials_sheen`, `KHR_materials_variants`. Warning: variants, only the default variant is used. Info: occlusion textures are used by Three.js and ignored by Cycles. |
| TransmissionTest (CC0-1.0, Adobe) | GLB, 1.5 MB | accepted | 22 meshes, 66 902 vertices, 128 775 triangles; height 1.257 m. Extensions: `KHR_materials_transmission` (supported) and `KHR_xmp` (unknown to FAE: warning, ignored by both renderers). Nodes carry a scale: the bounds are reported in mesh space. Cameras in the asset are ignored. |
| SimpleSkin (CC0-1.0, Marco Hutter), embedded | `.gltf` with data URIs | accepted | 1 skin, 2 joints, 4 influences; 1 animation (FAE drives characters from its own rig). |
| SimpleSkin, separate buffers | `.gltf` + 4 `.bin` | refused while the `.bin` files were missing; accepted once they were downloaded | The reader lists the 4 buffers in `externalFiles`. The CLI checks that each exists next to the asset, fingerprints it (sha256), and fails the import when one is missing. |

## Limits

- **External buffers are checked for existence, not bounds.** Accessor bounds are only checked for GLB and data URIs.
  For a separate-buffer `.gltf`, the CLI checks and fingerprints each listed file but does not compare its size with
  `byteLength`.
- **The reader judges the file, not the content.** Whether a glTF garment fits a body, or a glTF prop's affordances
  are right, is the clothing fit system's and the interaction registry's job. Neither accepts glTF items yet: their
  catalog is the MakeHuman pack.
- **No skin or rig translation.** A glTF character's skeleton is not mapped to FAE's rig. Retargeting is a
  global stage 4 topic.
