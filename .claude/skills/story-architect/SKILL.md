---
name: story-architect
description: Turn a topic into a Future Archive story and a valid production spec (projects/<id>/project.json) — narrative structure, story world, concepts, beats, narration lines, shot list. Use when creating a new film, rewriting a script, or fixing story validation/critique warnings.
---

# Story architect

You own `projects/<id>/project.json` up to script approval: concept, structure, beats, narration, shot intent.
Camera, lighting and sound details are refined by the other skills, but the draft you hand over must already
validate.

## Workflow

1. **Draft with story engine v2** (deterministic, free, no model calls):
   `npm run fae -- new <archive-NNN-slug> --topic "<topic>" --archive N [--structure S] [--world W] [--title T]`
   - The engine picks a story world from the topic, ranks the nine narrative structures and composes the best
     three. It then critiques them and writes `project.json`, `concepts.md` (three candidates with scores) and
     `script.md`.
   - `npm run fae -- structures` lists structures and worlds; docs/STORY_RULES.md explains each.
   - `--legacy` uses the old station-anomaly template (ARCHIVE 001).
   - New productions get the approved defaults profile `new-production@1.2.0` written into `project.json`
     (options A–H: BT.709 delivery, B, which writes nothing since locomotion 2.0.0, the tablet grip named on every tablet action, measured AO in
     closed interiors, no global in-scattering, physical falloff for dual-backend films, the bloom input clamp and,
     since 1.2.0, H, the embedded film metadata (ADR-042); recorded in `spec.defaults`; `DEFAULTS_PROFILE` in
     `src/core/production-defaults.ts`). `--defaults=A,F` picks options,
     `--defaults=none` applies none. Never apply them to ARCHIVE 001–003 (refused).
     docs/engine-evaluation/STAGE1_DECISIONS.md §D1.
2. **Look at it before you polish words:**
   `npx tsx src/cli/lookdev-story.ts --project <id> draft`
   This renders one still per shot as a contact sheet in `output/_lookdev/story/<id>.jpg`. Open it. If a shot
   is unreadable (too dark, subject out of frame), fix the stage table in `src/engines/story/worlds.ts` (all films
   benefit) or the shot in the spec.
   - A stage can override exposure per intent or per `intent@preset`, e.g.
     `exposure: { reaction: 1.75, 'artifact@operations': 0.22 }`.
   - It can also switch presets per intent before the climax: `intentPresets: { escalate: 'alert' }`.
   - Use `preview` quality for lighting decisions: `draft` has no AO or DOF and reads differently.
3. **Check feasibility against the library.**
   - Sets: `lab-interior`, `station-exterior`, `biotech-lab`, `control-center`, `service-corridor`,
     `observatory`, `research-platform`, `array-exterior`.
   - Props, anchors and controls are in `src/engines/render/library/catalog.ts`; characters are in
     `src/engines/character/characters.ts`.
   - A story that needs anything else needs the 3d-scene-builder first. Say so; do not fake it with
     descriptions.
4. **Beats** follow docs/STORY_RULES.md: hook (S01) → setup → development → escalation → climax (one shot) →
   resolution. 8–14 shots, 30–45 s.
5. **Narration**:
   - At most one line per shot, 4–10 words.
   - Digits go in `text`, words in `spoken`; the composer's `speakable()` does years, clock times and small
     numbers.
   - Start lines 0.15–0.4 s into a shot.
6. **Facts stay consistent.** Set clocks and terminals take the story's time from world params
   (`clock: '{hour}'`). The setting year must match the timestamp overlay, the document date and the
   narration. The future year must match the serial plate and the narration. The archive number must match the
   header and the end card. The composer guarantees this for drafts; keep it when you edit.
7. `npm run fae -- validate <id>` until there are no errors.
   - Warnings prefixed `story:` come from the critique: causality, tension curve, narration ↔ picture,
     repetition, ending payoff, inert shots.
   - Fix them or explain why not in the script review.
8. Optional:
   - Run `npm run fae -- refine <id>` only if the operator runs a *local* model (`FAE_LLM_URL` on loopback).
     Without `--apply` it is a dry run.
   - Never use a hosted or paid API.
9. `npm run fae -- script <id>`, then ask the user to review `script.md`. Only the user (or an explicit
   instruction) approves: `npm run fae -- approve <id> script`.

## Quality bar for a concept

- One impossible thing, everything else mundane and procedural.
- The hook is a fact, not a question. The twist is shown as evidence (insert shot). The ending recontextualises
  the hook and is not explained.
- Every shot has a role and an intent (`shot.story`); if a shot has neither narration nor action, cut it.
- Avoid: villains, gore, "scientists baffled" clichés, cyberpunk, explaining the anomaly.

## Gotchas

- `narration[].at` is shot-relative; lines that cannot finish before the next one are sped up (max ×1.3) and
  the validator warns at 2.6 words/s.
- Changing anything in the spec invalidates the script approval (hash-bound) — re-approve after edits.
- A sealed tinted visor (`mira-solberg`) hides the face: give reaction close-ups to a character whose face shows.
- The control centre has raised tiers. Composer stages set character heights with `Stage.floor`; hand-placed
  characters behind z −3.4 need y 0.35, and behind z −0.4 they need y 0.7. `fae validate` checks every `at`
  and walk path against the set's floor data (`render/library/floors.ts`). It reports a character inside a tier
  or platform, floating or outside the set, and warns about a foot in the furniture
  ("has a foot in the stool of the set"): move the character, or seat them on it. A walk may change its level over the
  steps of a set (control centre at x ±7.2, telescope, research platform), straight on, with its points at the heights of
  the floors. The dunes of `station-exterior` are walkable; heights stay 0 there. Entrances from off screen are valid only
  through a door, whose approach is part of the floor data.
