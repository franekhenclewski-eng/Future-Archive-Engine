# Story rules — how a Future Archive file is written

Rules marked **[validator]** are enforced by `src/engines/story/validate.ts`, those marked **[critique]** by
`src/engines/story/critique.ts`, which runs inside every `fae validate`. The rest are review criteria for the script
approval.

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
- Sound fits picture: no heard event without its source on screen or plausibly off screen, no flash without a
  hit, footsteps on the set's floor **[validator, sound-picture.ts]**.
- Generated drafts (`fae new`) keep dates consistent automatically (tested), but still need a human read.

## Narrative structures (story engine v2, `src/engines/story/structures.ts`)

Nine shapes. Each is a list of 10 slots (role → schema beat, staging intent, location, tension, duration, line
templates). `npm run fae -- structures` lists them.

| id | shape | ending | climax |
|---|---|---|---|
| `mysterious-discovery` | an object that cannot exist gets older and stranger until it wakes | open | flash |
| `experiment-out-of-control` | a nine-second test that does not stop | sealed | flash |
| `unknown-signal` | a reply to a message nobody sent — until the console sends it | warning | flash |
| `discovery-with-consequences` | cold open on the sealed room, then the survey that caused it; ends where it began | circular | flash |
| `documentary-investigation` | opens on the recovered page, reconstructs what the report left out | reveal | recording cuts out |
| `inexplicable-phenomenon` | everyone sees it, no instrument records it, it ends everywhere at once | unexplained | flash |
| `unexpected-technology` | a system works as designed — and does something else too | warning | flash |
| `alternate-history` | logs of a shift history does not record describe a future that partly came true | erased | recording cuts out |
| `ordinary-disturbing` | a routine night shift; one detail does not add up (three signatures, two people) | uncanny | blackout |

Roles: hook, context, inciting, investigation, evidence, escalation, revelation, twist, climax, aftermath, coda.
Intents (what the shot shows): establish, arrive, survey, instrument, operate, discover, examine, reaction,
evidence, escalate, climax, aftermath, artifact. Shots carry this as `shot.story = { role, intent, tension }`.

**Story worlds** (`src/engines/story/worlds.ts`) group the locations one film uses, its cast and its vocabulary:

- polar station (exterior + signal lab);
- deep array (array exterior + control centre + observatory);
- offshore (platform + containment lab);
- containment (lab + service corridors);
- grid control (control centre + service corridors).

The composer stages every intent with the set's *stage table*: entrance path, console, key object, reaction
spot, document surface and tension controls.

## Story critique **[critique]**

| check | error | warning |
|---|---|---|
| causality | a revelation/twist before any investigation or evidence; an aftermath before the climax (except a cold open) | climax without escalation; film ends on the climax |
| tension | — | climax not the peak; more than one drop > 0.2 before it; no rise; no release after; hook below 0.3 |
| lines | — | > 12 words; caption > 64 characters; hook without narration; first line after 0.6 s |
| repetition | identical lines | a content word in ≥ 3 lines; three lines in a row with the same opener |
| narration ↔ picture | — | "empty/nobody was" while people are on screen; instruments/data with no display or operator; "lights went out" with nothing darkening; glow/flash not shown; a document not shown in the resolution |
| contribution | — | no narration, no action and no change; static camera with nothing happening (inert) |
| ending | last shot not a resolution | no end card; ends on a question; no callback to anything set up before the climax |
| credibility | a timestamp that disagrees with the setting year | narrated years that never match the setting year |

Hand-written specs without `shot.story` are critiqued with tensions derived from the beats.

## Concept scoring (`fae new`, engine v2)

1. The topic picks a world by lexicon matches.
2. The nine structures are ranked by topic cues, and the top three are composed and critiqued.
3. Each candidate is scored:

   `score = 0.25·hook + 0.20·mystery + 0.15·payoff (structure priors) + 0.25·topic fit + 0.15·critique/100
   − 0.25 if the series already used the title − 0.2 per validation error`

4. `concepts.md` lists all three candidates with their breakdown.

Use `--structure` / `--world` to force a choice. `--legacy` runs the original station-anomaly template
(ARCHIVE 001 was made with it).

## Local LLM refinement (optional)

There is no paid API anywhere in the story engine, and a Claude Pro subscription does not include API access.
The optional refinement step therefore only talks to an OpenAI-compatible server running **on this machine**
(llama.cpp `llama-server`, Ollama, LM Studio). Point to it with `FAE_LLM_URL=http://127.0.0.1:<port>/v1`. Any
non-loopback URL is refused.

`npm run fae -- refine <id>` asks the model to reword each line. A proposal is applied (with `--apply`) only if it:
- fits the word budget;
- adds no numbers or dates;
- duplicates no other line;
- does not lower the critique score.

Every proposal is listed with the reason it was accepted or rejected.

Status: the adapter is implemented and tested against a local mock server. No model is installed in the cloud
container or connected to the adapter.

Candidates for a local install:
- Qwen2.5-1.5B-Instruct GGUF (Apache-2.0, ~1.1 GB): downloaded and checked with llama.cpp in the git-ignored resource
  cache, not integrated (15.8 tokens/s on 4 vCPU; it ignored a format instruction in its one test). Connecting it is
  global stage 7 work and still needs a decision about CPU time and quality
  ([resources/RESOURCE_REGISTRY.md](resources/RESOURCE_REGISTRY.md));
- Llama-3.2-3B-Instruct: rejected in the resource audit on licence grounds (registry entry `llama-3-2-3b`).

Rule-based lines remain the default and are what every render so far used.
