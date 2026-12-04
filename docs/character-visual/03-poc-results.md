# 3. Proof of concept — results

Comparison sheet (small JPEG, committed): `comparison-sheet.jpg`; motion frames from the animated previews: `motion-sheet.jpg`. Full-resolution frames and previews are in
`output/poc-character/` (not in git: regenerate with the commands below).

| Column | What it is |
|---|---|
| Current engine | `poc/character-visual/threejs-current/` — the same benchmark scenes with the production Three.js engine, final quality |
| New character in Three.js | The Blender-built character exported to GLB (183 762 triangles, flat PBR approximations of the materials) rendered by Three.js in SwiftShader (`poc/character-visual/threejs-glb/`). Scene A only. |
| New character in Cycles | `poc/character-visual/blender/scenes.py`, 1080×1920, 128 samples (adaptive), OIDN denoise, AgX |

Note: the Cycles frame of scene A was rendered before the panel-border fix (iso-line cuts); B and C include it.

## 3.1 Measured metrics (printed by the scripts, re-checked by `blender/tests.py`, 11/11 pass)

| Metric | Value | Limit |
|---|---|---|
| Scene B fingertip-to-key distance | 1.8 mm (final still), 2.0–2.6 mm (tests, preview) | < 5 mm |
| Walk: ankle drift during flat stance | 0.0 mm | < 5 mm |
| Walk: leg reach error while in contact | 0.0 mm (automatic pelvis drop) | < 5 mm |
| Walk: knees pointing forward | 104/104 leg-frames | all |
| Lowest worn point after grounding | 0.00 mm | ±1 mm |
| Identity hash | deterministic, distinct per character | — |

## 3.2 Performance (measured on 4 vCPU, no GPU)

| Render | Time |
|---|---|
| Cycles 1080×1920, 128 samples, haze — scene A / B / C | 1327 s / 1102 s / 1160 s per frame (A and part of C ran alongside tests) |
| Cycles 540×960, 32 samples, haze (look-dev) | ~75 s per frame |
| Cycles 324×576, 6 samples, no haze (motion check) | 4.5 s per frame |
| Cycles 432×768, 10 samples, haze (animated previews, 36–48 frames) | 18.2–20.4 s per frame |
| Three.js/SwiftShader, new character, 1080×1920 | 0.15 s (single frame, no AO/DOF) — **under-measured**: `gl.finish()` did not wait for the GPU process; re-measured in 06-iteration-2.md §6.7 at 0.82 s |
| Three.js current engine, final quality | ~3 s per frame (docs/PERFORMANCE.md) |
| Building a dressed character | 5–10 s; a scene with sets 9–30 s |

**Consequence:** a 60-second film is 1440 frames. At final Cycles quality (~19 min/frame) that is ~450 hours on this
machine — not feasible. Even at preview quality (432×768, ~18.5 s/frame) it is ~7.4 hours. Cycles on 4 vCPU fits stills, thumbnails and a few seconds of character insert at reduced
quality; full films need either much more CPU, a GPU (Cycles GPU or UE5), or the hybrid split where only selected
shots use Cycles. This is a hardware/cost decision for the user.

## 3.3 Acceptance criteria — verdict after inspecting the frames

| # | Criterion | Verdict |
|---|---|---|
| 1 | Continuous deforming body | **Pass** — no joints or gaps in A/B/C |
| 2 | Suit reads as a garment | **Pass with reservation** — anatomy is mostly hidden; a slight chest form remains on the female body |
| 3 | Material separation | **Pass** in Cycles (fabric, rubber, painted shell, metal, gold visor); weaker in Three.js (flat approximations) |
| 4 | Clean construction lines | **Pass** in B/C after the iso-line cut; A (older render) still shows stair-steps at the forearm/knee panels |
| 5 | Believable hands | **Partial** — thumb fixed, but gloves are blobby at 100 % |
| 6 | Exact object interaction | **Pass** — 1.8 mm; the pointing arm rises on an arc (fixed after preview B showed it sweeping across the chest) and aims at the display |
| 7 | Ground contact | **Pass** — 0.0 mm drift, soles on the floor |
| 8 | Natural walk | **Pass with reservation** — knees forward, heel/toe roll, bob/sway, arm swing; still procedural-looking, no secondary motion; feet land slightly towards the midline. Idle (A) motion is very subtle |
| 9 | Cinematic integration | **Pass** — key/rim/haze, DOF, composed 9:16 frames |
| 10 | Facial policy / originality | **Pass** — helmets and visors only; original design |

**Overall:** a clear step from the mannequin baseline. 8 of 10 criteria pass (2 of them with reservations), 1 is
partial (hands), and criterion 4 is not yet shown in a final frame of A. The result is "stylized CG character"
rather than full "cinematic stylized realism": the next iteration should target gloves, fabric folds at joints
(geometry, not only bump), helmet design variety and a re-render of A.

## 3.4 Scores (1–5, separate axes; judgement after inspection, not automated)

| | Current engine | New char. in Three.js | New char. in Cycles |
|---|---|---|---|
| Technical correctness | 2 | 4 | 4 |
| Visual quality | 2 | 3 | 4 |
| Artistic quality | 2 | 3 | 3–4 |
| Production suitability | 5 | 4 | 2 (render time on 4 vCPU) |

## 3.5 Reproduce

```bash
scripts/fetch-makehuman.sh                               # (was poc/character-visual/fetch_assets.sh) CC0 MakeHuman data, sha256-pinned (~7.8 MB)
B=/opt/blender-4.5.17-linux-x64/blender                  # Blender 4.5 LTS, installed outside the repo
$B -b --factory-startup --python poc/character-visual/blender/scenes.py -- --scene A --mode still --samples 128
$B -b --factory-startup --python poc/character-visual/blender/scenes.py -- --scene C --mode preview --samples 10 --res 0.4 --end 48
$B -b --factory-startup --python poc/character-visual/blender/tests.py
npx tsx poc/character-visual/threejs-current/render.ts final
$B -b --factory-startup --python poc/character-visual/blender/export_glb.py -- --scene A --out output/poc-character/glb/researcher_A.glb
npx tsx poc/character-visual/threejs-glb/render.ts output/poc-character/glb/researcher_A.glb output/poc-character/glb/threejs_A.png 1
```
