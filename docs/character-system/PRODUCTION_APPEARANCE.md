# Clothing and hair in productions, and look approval (decisions D7, D8)

Internal Stage 2 Part V (global stage 3). The owner approved two decisions
([STAGE2_ACCEPTANCE_CHECKLIST.md](STAGE2_ACCEPTANCE_CHECKLIST.md#decisions)):

- **D7 (O2):** productions may select clothing and hair;
- **D8 (O4):** every generated character's look is approved by the owner before it appears in a film.

This page is the contract that puts both into the production spec, and the part that is not built yet.

## The spec

A cast member that draws a generated body (`cast[].body`) may name an appearance file, `cast[].appearance`. The file
has the same fields as the appearance block of an e2e run, and an e2e run file can be named as it is (its `appearance`
block is read):

- items from the catalogue (garments, shoes, headwear, hair);
- skin and eyes;
- parametric colours (sRGB, from the spec only: no colour is made up);
- equipment.

```json
{
  "id": "operator",
  "character": "operator-ops11",
  "role": "operator",
  "body": "config/characters/testbed/testbed-operator-athletic.json",
  "appearance": "config/characters/e2e/runs/e2e-01.json"
}
```

## Validation (`src/engines/character/look-approval.ts`, `npm run fae -- validate`)

An appearance is refused, with a message that names the reason, when any of these holds:

1. **The production is protected.** ARCHIVE 001–003 keep the costumes they were approved with.
2. **There is no generated body.** Clothing and hair are fitted to a generated body.
3. **The appearance is invalid.** For example, an item outside the catalogue or two garments on one layer
   (`appearanceIssues`).
4. **There is no look approval** for this exact character and appearance (D8). The message prints the key to record.
5. **The production renderers do not draw generated clothing and hair yet.** An approved look is refused with that
   reason rather than drawn as the sealed-suit costume. A silent substitution is not allowed. See
   [the open part](#what-is-not-built-yet).

## Look approval (D8)

Approvals live in `config/characters/look-approvals.json`. **Only the owner writes them**, after reviewing the
character's sheets (the e2e or dress views, in both renderers). The repository ships with no approval.

Each record holds:

- `character`: the spec path;
- `appearance`: the appearance file path;
- `key`;
- `approvedBy`, `date`, and the reviewed `sheets`.

The key comes from `character look-key <spec.json> <appearance.json>`. It is a hash of:

- the character's identity fingerprint (id, body, head);
- the generator and appearance versions (`mh-skeletal@1.5.0`, appearance 0.5.1);
- everything the look is made of: items, skin, eyes, colours, weight transfer, equipment;
- the face-correction profile, when the appearance names one;
- the wear, when it is above 0. The appearance stage draws it (darker knees, elbows, seat, cuffs, hems and toes),
  so an approval of the clean look does not count for a worn one. A clean look (no wear, or wear 0) keeps the key it
  had before wear was part of the key.

Generation is deterministic, so equal inputs and versions rebuild exactly the reviewed result. Any change to them
(a recolour, another item, more wear, a new generator version) changes the key. The old approval then no longer
counts, and the validator says so ("given for other inputs or versions").

```bash
npx tsx src/cli/character.ts look-key config/characters/testbed/testbed-operator-athletic.json config/characters/e2e/runs/e2e-01.json
```

## The MakeHuman appearance pack

D7 allows the catalogued CC0 items (MakeHuman clothes, shoes and hair; [ASSET_LICENSES.md](ASSET_LICENSES.md)) in
productions. Their registry status stays `validated`, not `integrated`. A record becomes `integrated` when a
production actually draws it, which needs the step below.

## What is not built yet

The production renderers build every cast member in the sealed-suit costume (`costume.py`, `builder.py`). Drawing the
fitted garments and hair in a production scene instead needs four things:

- in Cycles, appending the dressed objects from `dressed.blend` in place of the costume;
- for Three.js, exporting them in the identity asset (`identity_asset.py`);
- converting their materials by preset, as the dressed comparison does ([THREEJS_APPEARANCE.md](THREEJS_APPEARANCE.md));
- letting the shot acting that assumes the suit work with them (gloves, helmet, held props).

This is the next integration step, item S3-9 in [STAGE3_DEPENDENCIES.md](STAGE3_DEPENDENCIES.md). It comes before
global stage 5: on 2026-12-27 the owner gave leave to draw the best characters that the library has in the renderers, and asked
the same day that the work start at once, beside the end of global stage 4.

The five characters of ARCHIVE 001–003 have no generated body yet: Three.js draws them from simple shapes, turned (lathe)
surfaces for the torso and the limbs, spheres, capsules and cylinders for the head and the hair
(`src/engines/character/runtime/body.ts`). The plan of this step therefore gives each of them a body, a face, hair and clothes
after their description. Rule 1 above (protected productions) stays for a character until the owner has approved its new look
from pictures. Until the step is done,
`PRODUCTION_RENDERERS_DRAW_APPEARANCE` is `false`, and the validator refuses even an approved appearance.

Tests: `tests/look-approval.test.ts`.
