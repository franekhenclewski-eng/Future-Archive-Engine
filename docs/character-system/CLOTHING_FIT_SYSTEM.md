# Clothing fit and layering

Internal Stage 2 Part III (global stage 3). Experimental and opt-in: no production can select an item (the spec has no
field for it), and ARCHIVE 001–003 keep their sealed suits. Code:

- `src/engines/character/system/appearance.ts`: catalog, layers, clearances, tolerances, request and checks;
- `src/engines/character/system/asset-import.ts`: what an asset file may contain;
- `src/pipeline/appearance.ts`: the runner (asset validation, provenance, Blender, report);
- `src/engines/character/generation/blender/appearance_gen.py`: fitting, layering, measurement and views.

Tests: `tests/appearance.test.ts`, `tests/appearance-cache.test.ts` (the reuse key).

```bash
scripts/fetch-makehuman.sh --appearance       # 86 pinned CC0 files, 102 MB, sha256-checked
npx tsx src/cli/character.ts dress <body-dir> <appearance.json> [--force]
```

A dressed result is reused unless `--force` is given, and only for the same request, appearance version and Blender,
built from the same asset files: `assets.key` beside `appearance.json` holds a key of the sha256 of every validated
file (worn items and skin), the five head proxies (eyes, eyebrows, eyelashes, teeth, tongue), the eye texture in use
and the files the body is rebuilt from (base mesh, the body's targets, skeleton, weights). It must also come from the
same generator sources: `source.key` beside it is the key of `appearance_gen.py` with the modules it imports, by the rule
of the generated bodies ([BLENDER_GENERATION_PIPELINE.md](BLENDER_GENERATION_PIPELINE.md) step 3). A failed build leaves no
key, so it is built again. Runs for one directory run one after the other, in one process and across processes: a run
holds `.run.lock` in the directory (`src/pipeline/dir-lock.ts`) and waits while another run holds it. A lock is taken
over only when its process has certainly ended, by one waiter at a time: same machine and another boot, as the kernel's
boot id tells on Linux (the machine restarted since; elsewhere boots are not told apart), or same machine and PID
namespace, and the pid is gone, is a process that has ended but was never reaped (a zombie, told on Linux), or now
belongs to a process started at another time. Any other lock, held from another machine or container (machines are told
apart by host name) or by another thread of the same process, is waited for (at most two hours, then the error names the
files to remove).

`<body-dir>` is a generated body (`output/_characters/<id>/<requestHash>`). An appearance spec names the items, the skin
and the eyes:

```json
{ "id": "e2e-layered", "items": ["female_sportsuit01", "male_worksuit01", "shoes02", "short02", "fedora01"],
  "skin": "young_caucasian_male", "eyes": "brown", "irisStudy": true, "views": { "samples": 24 } }
```

## Principles

1. **The body is never changed.** The appearance stage rebuilds the body from its recorded factors and refuses to
   continue unless the rebuilt geometry hash equals the generated one. Garments adapt to the body, not the reverse.
   MakeHuman's `delete_verts` (skin a garment hides) is applied only as a **render mask**: a vertex group plus a Mask
   modifier. The body mesh, its hash and the anatomy fingerprint stay the same, and taking the garment off brings the
   skin back.
2. **Every asset is read as data.** `.mhclo`, `.mhmat` and `.obj` are parsed by FAE's own readers. Shader lines,
   `mtllib` and weight files are listed as ignored, not followed. Paths must stay inside the asset root. See
   [ASSET_VALIDATION.md](ASSET_VALIDATION.md).
3. **Measured, not assumed.** Every result reports what it did: vertices moved and by how much, what lies inside
   what, and in which pose.

## Fitting

A MakeHuman proxy vertex is a barycentric combination of three base-mesh vertices plus an offset, scaled by the
distance between two reference vertices per axis.

Clothing and hair are **fitted on the final proportioned rest body**, as MakeHuman fits a proxy to a morphed mesh.
The head proxies (eyes, brows, lashes, teeth, tongue; Part II) keep their own method: they are fitted on the shaped
base and moved by the proportioning.

Why the two differ was measured on bench-03:

- **Non-convex coordinates.** Up to 68 % of a shoe's fitted vertices have a negative barycentric weight (for example
  0.74, −0.65, 0.91). Those references sit on the shin, the foot and the toes.
- **Blending extrapolates.** Moving such a point by blending the bones' transforms with those weights pushes it far
  from the skin:

  | Item | Moved by bone blending: p95 / max distance to the skin | Fitted on the final body: p95 / max |
  |---|---|---|
  | shoes01 | 123 / 172 mm | 23 / 27 mm |
  | shoes02 | 131 / 166 mm | 21 / 25 mm |
  | long01 hair | 124 / 624 mm (one vertex moved 1.27 m) | 60 / 82 mm |
  | male_worksuit01 | 33 / 58 mm | 32 / 57 mm (same within 6 mm) |
  | fedora01, short02 | — | same within 0.4 mm |

  The first renders showed this as balloon-shaped shoes.
- **Reported by the validator.** `validateMhclo` counts the non-convex vertices (`summary.nonConvex`) and reports
  them as information.

## Layers

The layers, from the skin outwards, are `base`, `mid`, `outer` and `shell`. Hair is placed first. Each layer keeps a
minimum clearance to what is under it (`LAYER_CLEARANCE`); these are estimates from fabric thickness, recorded with
every result:

| Layer | Clearance | Basis (estimate) |
|---|---|---|
| base | 1.5 mm | knit, ~1 mm plus margin |
| mid | 3 mm | woven shirt or trousers |
| outer | 4 mm | work suit, jacket |
| shell | 5 mm | stiff shell, hat band over hair |
| hair | 1 mm | hair cards on the scalp |

Items are placed hair first, then in MakeHuman's own draw order (`z_depth`, lower nearer the skin: shoes 5, garments
and hats 50), then in that layer order (appearance 0.2.0; 0.2.1 below). For each item:

1. **What is under it.** This is the visible skin (not hidden by its own mask or one already applied) plus the items
   already placed whose regions (`covers`) overlap its own. Shoes cover `feet` and `legs`, because a shoe's upper
   reaches the shin: a trouser leg is fitted over it, and the layer checks look for the shoe coming through the
   trouser leg (`<shoe>.under.<garment>.<pose>`). Hair is never under a garment.

   In appearance 0.1.0, shoes were placed last and against the feet only. The end-to-end run found the result:
   on e2e-03 (1.53 m) the upper of shoes06 came through the jeans as light patches on both shins, and no check saw
   it, because the trouser leg and the shoe were never compared ([END_TO_END_VALIDATION.md](END_TO_END_VALIDATION.md)).
   Measured afterwards on e2e-01's `dressed.blend` with the shoe's own face normals: 12 trouser vertices were inside
   shoes01 with 0.1.0 (up to 5.7 mm), unchecked.
2. **Which way is out.** A shoe under this item is seen with every face turned away from the body
   (`faces_away_from`), whatever the asset says. A shoe's lining faces the leg a millimetre inside its upper; with that
   orientation the first 0.2.0 runs left 1–3 trouser hem vertices (0.2–1.7 mm) inside the shoe on six of eleven
   bodies, pushed back and forth between lining and upper. Only the surface an item is fitted over is turned; the
   item's own mesh is unchanged.

   Garments are not turned face by face (appearance 0.2.1). A garment is one sheet, already turned outwards as a whole
   (`orient_outwards`). Turned face by face, a loose sleeve whose nearest skin is another limb was flipped: about a
   quarter of the sports suit's faces on bench-03. A work suit vertex lying on the sports suit was then left 1.7 mm
   inside it (bench-03), and one casual suit vertex on ctrl-face-broad-strong; both were fitted-state failures
   (`<item>.inside`).
3. **Resolve.** A vertex closer than the clearance to the surface under it moves out along that surface's normal, at
   most four passes. Only vertices whose nearest surface is within 2 cm count. Farther away there is nothing directly
   under the vertex (hidden skin, an opening), and the sign of the distance means nothing. The report gives the
   counts before and after (inside, within clearance), the number moved and the largest move.
4. **Shells of one item.** One asset can hold several disconnected shells. male_worksuit01 contains a T-shirt under
   its bib: a white island in its texture. A shell whose vertices lie mostly inside another shell is under it, and
   where it shows through it is pressed back under by 1.5 mm (`self_layer`). On bench-03, 89 shirt vertices were
   pressed under the bib. Before this step the shirt showed through the bib in white patches: seen in the first renders
   and gone in the last.
5. **Layers under it.** A vertex of a lower item that lies over this item (on the normal of one of its points) and
   less than 2 cm outside it is pressed in under it by this item's clearance, as a garment is compressed by the one
   over it. Reported as `compressedUnder`.
6. **Hair under headwear.** Seen from the middle of the head, a hair vertex beyond the hat is pulled in under it.
   On bench-03, 494 hair vertices went under the fedora.
7. **Skin weights.** A garment vertex takes the skin weights of the skin point under it (barycentric in the nearest
   triangle, top four bones). This is `weightTransfer: "surface"`, the default. The alternative, `"references"`
   (interpolating the weights of the fitting's reference vertices, MakeHuman's way), is kept for comparison. On
   bench-03 the surface transfer gave 24 of 37 checks against 22 of 37. Hair keeps its reference weights.

## What is measured

| Measure | Definition |
|---|---|
| `layerResolve.after.inside` | vertices still inside what is under the item (within 2 cm) |
| covered skin | skin vertices up to 4 cm inside the item **and under its surface**: offset from the normal of the nearest item point ≤ 2 mm (`coverLateral`). Beside a hem or an opening the nearest point is on the edge and the offset is sideways, so that skin is next to the garment, not under it. Only visible covered skin counts for poke-through: masked skin is not drawn. |
| `pokeThrough` (per pose) | covered visible skin outside the item by more than 2 mm, with the body regions it lies in (`pokeRegions`) |
| `layerPoke` (per pose) | vertices of a lower item that the item covered in the bind pose and that are outside it in the pose |
| `contactInside` (per pose) | visible skin the item does not cover that is inside it, for example a hand resting on a trouser leg, with its maximum and 90th-percentile depth (`maxDepthMm`, `p90DepthMm`, from appearance 0.4.1). Reported, not judged (see Limits) |
| `selfLayer`, `compressedUnder` | what the two pressing steps changed |

The poses are `bind` (the fitted state itself) plus `stand`, `walk`, `sit`, `reach` and `overhead` (the body
generator's C10 poses).

Gates (`APPEARANCE_TOLERANCE`) are new, so there were no earlier values to weaken. They are estimates, to be revised
from results:

- `inside` after resolve: 0;
- skin poke-through: ≤ 2 % of covered visible skin per pose;
- inner layer showing: ≤ 2 % per pose;
- hair scalp coverage: ≥ 0.6;
- hair clipping: ≤ 1 % per pose.

The body's own gates (C1, C4, C10) are judged before dressing and never changed by it.

## Results (2026-12-07, Blender 5.0.1, generator 1.3.0, appearance 0.2.1)

Sheet: [appearance/appearance-sheet.jpg](appearance/appearance-sheet.jpg).

- **Top row:** bench-03 in layered work clothes.
- **Feet:** shoes01 and shoes06 after the first fitting fix (appearance 0.1.0, shoes still fitted last). The shoes
  under the trouser hems with 0.2.1 are in the end-to-end sheet, feet column
  ([benchmark/e2e-characters.jpg](benchmark/e2e-characters.jpg)).
- **Bottom:** four other bodies.

| Body | Items | Checks | Bind pose | Failing |
|---|---|---|---|---|
| bench-03 average | sportsuit (base) + worksuit (outer) + shoes02 + short02 + fedora01 | 35/49 | all pass | skin poke-through 3.4–11.5 % (neck, upper arms) in every skinned pose; sportsuit under worksuit 2.1–6.6 % (overhead, stand, walk, sit) |
| bench-02 petite | female_casualsuit01 + shoes06 + ponytail01 | 18/23 | all pass | poke-through 2.3–8.1 % (neck, upper arms) |
| bench-04 heavy | male_casualsuit02 + shoes01 + short02 | **29/29** | all pass | — |
| bench-05 muscular | female_elegantsuit01 + shoes02 + afro01 | 15/17 | all pass | poke-through 2.2 % in stand and sit (neck, forearm, waist) |
| bench-06 tall | sportsuit + worksuit + shoes01 + long01 | 35/42 | all pass | poke-through 2.6–8.3 % (neck, upper arm); sportsuit under worksuit 3.9 % in sit |
| bench-01 athletic | male_casualsuit02 + shoes06 + bob01 | **29/29** | all pass | — |
| ctrl-face-broad-strong | sportsuit (base) + female_casualsuit01 (mid) + shoes02 + braid01 | 32/42 | sportsuit 1 of 163 (0.6 %) | poke-through 4.1–11.7 % in every skinned pose (sportsuit and casualsuit); inner layer under the casualsuit within 2 % in every pose |

The counts are higher than with appearance 0.1.0 (for example 23 → 29 on bench-01): every garment over a shoe now
has a `<shoe>.under.<garment>` check in each of the six poses. Each of them passes on every body: no shoe comes
through a trouser leg in any pose.

Further measurements:

- **Body unchanged:** on all seven bodies (hash check).
- **Layer resolve:** ends with 0 vertices inside on every item. The largest single move is 25 mm (worksuit over the
  sportsuit, bench-03).
- **Shoes:** moved 0–6 vertices (at most 1.2 mm) on each body. They sit on the foot.
- **Contact:** on bench-02 in the stand pose, 84 vertices of the right hand's fingers are inside the jeans (visible
  in the side view). In the other poses, at most 14 vertices on any body (bench-05, overhead).

Reading the failures:

- **All in skinned poses.** Every failure is in a skinned pose, at the neck opening and the upper arm (armpit), where
  linear blend skinning moves skin and garment differently.
- **None at bind.** No check fails in the fitted state (one sportsuit vertex of 163 on ctrl-face-broad-strong, within
  the gate).
- **Few vertices.** The visible covered skin is small (48–392 vertices: the masks hide the rest), so 3–9 vertices
  are already several percent.
- **What would fix it** is pose-time collision or corrective shapes. Those are the same Stage III (global stage 4)
  dependency as the remaining C10 contact failures ([C10_DEFORMATION_IMPROVEMENTS.md](C10_DEFORMATION_IMPROVEMENTS.md)).
- **Not done here:** neither is done, and no gate was changed.

Runtime: 20–36 s per dressed body on 4 vCPU (rebuild, fitting, five poses, four Cycles views at 24 samples); peak
RSS ~1.1 GB.

## Coverage of clothing categories

| Category | Covered by | Status |
|---|---|---|
| base layer (knit) | female_sportsuit01 | fitted, tested in layers |
| casual | female_casualsuit01, male_casualsuit02 | fitted |
| formal | female_elegantsuit01 (blouse and skirt) | fitted |
| workwear | male_worksuit01 (with built-in shirt) | fitted, multi-shell |
| footwear | shoes01, shoes02, shoes06 (shoes02 and shoes06 share one mesh; see ASSET_DISCOVERY.md) | fitted |
| headwear | fedora01 | fitted over compressed hair |
| protective, uniforms, lab coats, gloves, spacesuits | not in the CC0 pack | the internal Stage 1 (global stages 1 and 2) procedural costume system (sealed suit, gloves, helmets) still covers them in productions; see ASSET_DISCOVERY.md |

## Limits

- **No cloth simulation** (out of scope): garments are skinned, so they do not drape, fold or slide.
- **Pose-time interpenetration** (above) is measured and reported, not corrected.
- **Hand–garment contact** is measured (`contactInside`), not prevented. In P0 it is deep: on e2e-01 the hands are
  up to 39 mm inside the jeans (p90 13.7 mm), visible in the dressed views ([VISUAL_REVIEW_PART4.md](VISUAL_REVIEW_PART4.md)).
- **Clearances and tolerances are estimates.**
- **The texture is the asset's.** female_casualsuit01's jeans show light patches at the hem where the texture's UV
  islands meet its background.
- **Not drawn in films:** the Three.js runtime does not draw these garments; `dressed.glb` is exported for that work.
