---
name: story-architect
description: Turn a topic into a Future Archive story and a valid production spec (projects/<id>/project.json) — concepts, beat structure, narration lines, shot list. Use when creating a new film, rewriting a script, or fixing story validation errors.
---

# Story architect

You own `projects/<id>/project.json` up to script approval: concept, beats, narration, shot intent. Camera,
lighting and sound details are refined by the other skills, but the draft you hand over must already validate.

## Workflow

1. **Draft from the generator** (deterministic, free):
   `npm run fae -- new <archive-NNN-slug> --topic "<topic>" --archive N`
   It writes `project.json`, `concepts.md` (3 scored concepts) and `script.md`. Read `concepts.md`; if a non-top
   concept is better, rewrite the spec's `concept`, narration and overlays accordingly.
2. **Check feasibility against the library** before writing: sets are `lab-interior` and `station-exterior`
   (anchors and controls in `src/3d/library/catalog.ts`), props `unit7`, `teleprinter-note`, `office-chair`,
   `equipment-case`, `work-lamp`, `dropped-flashlight`, characters `ilse-maren`, `jonah-okafor`. A story that
   needs anything else needs the 3d-scene-builder first — say so, do not fake it with descriptions.
3. **Write the beats** following STORY_RULES.md: hook (S01) → setup → development → escalation → climax (one
   shot) → resolution with an open ending. 8–14 shots, 30–45 s total.
4. **Write narration**: one line per shot max, 4–10 words, digits in `text`, words in `spoken`
   (`"spoken": "Twenty thirty one"`). Start lines 0.15–0.4 s into a shot. Silence around the climax.
5. **Keep facts consistent**: year in narration = `timestamp` overlay = `unit7.params.assembled` = file stamp;
   archive number in `archive-header.sub` and `end-card.text`.
6. `npm run fae -- validate <id>` until there are no errors; treat warnings as review notes (fix jump-cut
   warnings by changing shot size or move).
7. `npm run fae -- script <id>` and ask the user to review `script.md`. Only the user (or an explicit
   instruction) approves: `npm run fae -- approve <id> script`.

## Quality bar for a concept

- One impossible thing, everything else mundane and procedural.
- The hook is a fact, not a question. The twist is shown as evidence (insert shot). The ending recontextualises
  the hook and is not explained.
- Avoid: villains, gore, "scientists baffled" clichés, cyberpunk, explaining the anomaly.

## Gotchas

- `narration[].at` is shot-relative; lines that cannot finish before the next one are sped up (max ×1.3) and
  the validator warns at 2.6 words/s.
- Changing anything in the spec invalidates the script approval (hash-bound) — re-approve after edits.
- Do not call paid LLM APIs for refinement; you are the refinement step inside Claude Code.
