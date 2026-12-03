# Story rules — how a Future Archive file is written

Rules marked **[validator]** are enforced by `src/story/validate.ts`; the rest are review criteria for the
script approval.

## Format

- 30–45 s, vertical, 8–14 shots. **[validator: length]**
- Narration ≤ 2.6 words/second overall, one line per shot at most in practice. **[validator: density, fit]**
- English, plain documentary register: past tense, short declarative sentences, no exclamation marks.

## Structure (beats must never go backwards) **[validator]**

| Beat | Share | Job |
|---|---|---|
| **hook** | first 2–4 s | One impossible fact, stated flatly, with a striking image. The first shot is always the hook. *"In 1987, a dead station received a signal."* |
| **setup** | ~20% | Place, time, who was there. Location card. |
| **development** | ~25% | Investigation; each shot adds one concrete detail (evidence). |
| **escalation** | ~20% | The twist becomes undeniable (an insert of the evidence), tension rises (alarm, countdown, Dutch angle). |
| **climax** | 1 shot | One event, one sound, one flash. Then silence. |
| **resolution** | ~20% | Aftermath and a **mysterious ending**: an open question, a last piece of evidence, "FILE STATUS: OPEN". Never explain the anomaly. |

## Writing the anomaly

1. Ground it first: real-feeling institutions, dates, places, procedures.
2. Show **evidence** rather than claims: a serial plate, a printout, a log entry, a screen. Every piece of evidence
   gets an insert shot.
3. One impossible thing per film. Everything else must be mundane.
4. The ending recontextualises the hook (the signal was a countdown; the note says *DO NOT BUILD IT*).
5. No villains, no gore, no jump-scare faces. Dread comes from implication.

## Narration lines

- 4–10 words per line; one idea per line; numbers written as digits in `text` (captions) and spelled in
  `spoken` when TTS would misread them (`"2031"` → `"twenty thirty-one"`).
- Leave 0.2–0.4 s after a cut before a line starts; leave silence around the climax.
- The VO never describes what the picture already shows; it adds the fact the picture cannot.

## Visual storytelling

- Vary shot sizes (≥ 4 sizes per film **[validator]**); avoid consecutive shots with the same size, place and
  move **[validator: jump-cut warning]**.
- Escalate the camera: static/slow dolly early → orbit and handheld in development → roll, shake and faster
  moves in escalation → stillness after the climax.
- Lighting presets follow the arc (dormant → flashlights → work → anomaly → aftermath).
- Characters are consistent and purposeful; every action motivates the next shot.

## Consistency checks before approval

- Every prop/character that matters in shot *n* is still where it was in shot *n+1* unless the story moved it.
- Dates match everywhere: timestamp overlay, narration, serial plate, file stamp.
- The end card names the archive number and title, and the file status.
- Generated drafts (`fae new`) keep dates consistent automatically (tested), but still need a human read.

## Concept scoring (generator)

`score = 0.30·hook + 0.25·mystery + 0.20·motif fit + 0.15·library feasibility + 0.10·narration fit − 0.25 if an
existing file already used that premise`.
Concepts that cannot be staged with existing sets score low; add sets before chasing them.
