# Part II known limitations

What Part II does not do, or does only partly. Each item says how it was found and what would close it.

## Bodies

- **Arms sink into the torso in P0.** P0 aims the arm bones straight down. Linear blend skinning with the default
  MakeHuman weights then pushes the inner upper arm into the torso side. The unproportioned reference body has
  412–1,696 self-intersecting triangle pairs there. Generated bodies differ from it by up to 0.34 … 2.65 in edge
  stretch, a 97° normal turn and 2 flipped faces, all at `upperarm02`
  ([GEOMETRY_AND_TOPOLOGY.md](GEOMETRY_AND_TOPOLOGY.md)).
  - C4 is measured in the bind pose; the P0 numbers are kept in every result.
  - Fix: better shoulder and upper-arm weights, or pose-space corrective shapes. This belongs to C10 (pose compatibility),
    not yet measured.
- **No eyes, teeth, brows or hair.** The CC0 asset set has them as separate proxies; the generator does not attach
  them yet. The views show empty eye sockets. Faces are therefore not judged (close-ups, C11, are not reviewable yet).
- **Strong face controls can make the mesh intersect itself, and C4 does not see it.** C4 compares against a
  reference that already carries the face targets. In `ctrl-face-broad-strong` that reference has 111 more
  self-intersecting pairs than bench-03; their location was not recorded. The skeletal solve added one more, at the
  lips, and C4 failed on it ([HEAD_AND_FACE_GENERATION.md](HEAD_AND_FACE_GENERATION.md)). Fix: a check of the
  shaped base against the plain base mesh (or a lip-separation check), and limits on combined mouth controls.
- **Neutral clay only.** No skin shading, no textures, no subsurface. The views are geometry references, not
  character renders.
- **Narrow calibration.** fae-anthro 1.1.0 comes from three bodies; each end of the skeletal-form axis is one body
  ([ANATOMICAL_FOUNDATION.md](ANATOMICAL_FOUNDATION.md)).
- **Age and posture** are in the spec but not in the body request, so they are not built: age does not change the skeleton or surface, and
  `posture` (e.g. bench-06's `stooped`) does not change the generated body, which is always built upright.
- **Soft-tissue shape** (`shape.*`) moves only through MakeHuman's measure targets. Girths are recorded, not solved
  to a target. Build 0.9 (benchmark 04) reads as stocky rather than heavy.
- **Asymmetry is skeletal plus four paired face targets.** There is no asymmetric soft tissue.
- **One topology.** All bodies share the base mesh. Extreme shapes beyond the targets' range are not possible
  without new targets (none were downloaded).

## Generation and measurement

- **Measurements are taken in P0**, which is fine for joint centres. Hand mesh length is measured in the hanging
  pose. Foot length is the skin extent, so it includes the toes' current curl.
- **Five solver iterations.** The largest residual is ≤ 2 mm on the benchmarks (bench-06, a 1.95 m body with
  +2 SD legs). An extreme request could need more.
- **Cross-version comparison was done for one body (bench-03).** Its hashes differ by rounding while the geometry is the same; see
  [BENCHMARK_BODIES.md](BENCHMARK_BODIES.md).
- **One Blender process at a time** (peak memory ~975 MB each with views); the generation is not parallelised.

## Technology

- **MPFB and the MakeHuman application were not installed or run** (GPL-3.0 / AGPL-3.0 code: a licence-sensitive
  dependency that needs approval). The evaluation compares them on documentation and on the shared CC0 data
  ([PART2_TECHNOLOGY_EVALUATION.md](PART2_TECHNOLOGY_EVALUATION.md)).
- **`scripts/setup-blender.sh`:** its download branch has not run end to end. Both installs pre-date it; its
  idempotent branch ran.
- **Production rendering stays on Blender 4.5.17.** Moving it to 5.x needs a reviewed re-baseline of every recorded
  Cycles output.

## Stage 1 decisions

- **D1 option B** (foot contact 3 as a new-production default) was approved while the boot-vertex floor check is
  still open. A new production should check its kneel framing.
- **D3:** the clamp changes how the glint's halo looks (faint and steady instead of large and pulsing). It was
  measured on one shot (S02).
- **D4:** a per-shot strength matches the level of the medium, not its shape (Cycles' lit cone against the pass's
  flatter veil). It was validated on two shots.

## Repository preflight

- **GitHub webhooks could not be inspected.** `gh api repos/<owner>/<repo>/hooks` returns HTTP 403 ("Access to this
  GitHub API path is not permitted through this proxy"). This was checked at the start of Part II and again at the
  end. No webhook configuration was verified, and none is claimed. CI status was read through the Actions API.
