# Universal human character system (Stage 2)

The goal: generate new, believable human characters for any story from structured specifications, reusing procedural
methods, modular blocks and CC0 assets, without a closed set of finished characters. Visual target: cinematic stylized
realism.

**Status (Part I):** the architecture is in place and the renderer-independent foundations are implemented and tested.
Nothing renders differently, and no production uses the new modules. The legacy character library remains the
source of truth for existing films. Stage 1 is not complete (criterion J), and the parts of Stage 2 that depend on it
wait ([ARCHITECTURE.md §5](ARCHITECTURE.md#5-stage-1-dependency-what-can-proceed)).

| Document | Contents |
|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | audit of the existing character code, target architecture (layers A–I), renderer integration, compatibility, dependencies, rig interface, what can proceed before Stage 1 is accepted |
| [GENERATION_MODEL.md](GENERATION_MODEL.md) | spec schema 1.0.0, proportions (foundation table), building blocks, resolution, generation technology |
| [IDENTITY_AND_VERSIONING.md](IDENTITY_AND_VERSIONING.md) | layered fingerprints, variants, approvals, migration rules |
| [ASSET_LIBRARY.md](ASSET_LIBRARY.md) | library structure, external asset records, licence policy, downloads |
| [HAND_PROP_INTERACTION.md](HAND_PROP_INTERACTION.md) | prop, grip site and hold model; feasibility; contact on any shape; the tablet as one case |
| [VISUAL_QUALITY.md](VISUAL_QUALITY.md) | Character Visual Acceptance Gate, benchmark library design, temporal metrics, Stage 1 integration |
| [IMPLEMENTATION_ROADMAP.md](IMPLEMENTATION_ROADMAP.md) | Parts by dependency |
| [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md) | what is implemented, validated, designed, blocked |

History: the earlier character work (diagnosis, technology evaluation, Blender PoC, shared identity models, parity)
is in [../character-visual/](../character-visual/); its architecture (doc 04) is the starting point this system
generalises.

## Use

```bash
npx tsx src/cli/character.ts check config/characters/example-senior-biotechnologist.json tablet@1.0.0:read
```

```bash
npx tsx src/cli/character.ts legacy researcher-hb04
```

```bash
npx tsx src/cli/character.ts props 0.17
```

`check` resolves a spec and prints:
- fingerprints per layer;
- proportions and sockets;
- the face per backend and the building blocks;
- what each backend can build;
- issues, legacy drawability and the gate.

It exits 1 on structural errors. `legacy` prints a library character as a spec. `props` lists every hold and its
feasibility for a hand length.

Code: `src/engines/character/system/` (pure TypeScript, no renderer imports); tests: `tests/character-system.test.ts`.
