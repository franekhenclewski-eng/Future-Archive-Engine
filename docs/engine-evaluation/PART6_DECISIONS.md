# Stage III Part VI (global stage 4) owner decisions: P6-O1 to P6-O3

Three decisions of Stage III Part VI (global stage 4) belong to the owner, and one more question is the owner's to
record in the security audit. All of them were open on 2026-12-20. **P6-O2 was taken on 2026-12-22 as recommended**, by
the working session under the owner's instruction of that day; the others are open (owner), and nothing in the
repository records any of them as answered by the owner. Until an open one is taken, the code keeps the behaviour named
in its "until decided" line, and nothing that waits on it is switched on.

Each entry gives the question, the plan's recommendation, what the code does today (with the file that does it) and
what waits on the answer. The recommendation is not a decision. When the owner decides, record the date and the answer
under the entry, then change the code in a separate, reviewed pull request.

| id | question | recommendation | state |
|---|---|---|---|
| P6-O1 | GPL tools used only as separate executables; HEVC | confirm the policy; keep HEVC opt-in after confirmation | open (owner) |
| P6-O2 | derived files, MP4 tags and a committed catalogue for ARCHIVE 001–003 | (a) yes, outside git; (b) no, sidecar only; (c) yes once a final is approved | decided 2026-12-22 as recommended |
| P6-O3 | default frame retention at final quality | `until-shot-verified` | open (owner) |
| security O5, O8 | films in public CI artifacts; unreleased material in a public repository | no film in a public artifact until decided | open (owner) |

## P6-O1. GPL tools as separate executables, and HEVC

**Question.** Confirm the policy that GPL-licensed tools (the system ffmpeg build with libx264 and libx265, Blender,
and since the X19 follow-up util-linux `setpriv`, GPL-2.0-or-later, which starts the Cycles Blender on Linux) are used
only as separate executables: run as their own processes, never bundled with FAE or linked into it.
The policy reconciles the brief's licence rule with the production encoder FAE has always used (libx264). There is no
other software H.264 encoder in the ffmpeg build here: it is configured with `--enable-gpl`, and libopenh264 is absent.

**Recommendation.** Confirm. Keep HEVC opt-in after the confirmation.

**Until decided.**
- H.264 is encoded with libx264 in a separate ffmpeg process, as before (`src/lib/media/encoding.ts`).
- On Linux `runBlender` starts Blender through `setpriv --pdeathsig KILL`, a separate executable that executes Blender
  in its place (`src/engines/cycles/blender.ts`); without `setpriv` Blender is started directly.
- The `hevc@1.0.0` preset is refused: the encoder throws (`src/lib/media/encoding.ts`), and the validator refuses
  `delivery.outputs: "hevc@1.0.0"` in a spec (`src/engines/story/validate.ts`)
  ([ADR-039](../production/adr/ADR-039-encode-validate-audio.md),
  [ADR-042](../production/adr/ADR-042-quality-downgrades-metadata.md)).

**What waits on it.** Enabling HEVC, and closing the licence item of the Part VI report. H.264 stays as it is either
way.

## P6-O2. ARCHIVE 001–003: derived files, tags and a committed catalogue

**Question.**
- (a) May a derived preview and poster be made for ARCHIVE 001–003? They are additive: the film does not change.
- (b) Should their films ever carry the `fae_*` MP4 tags? Writing the tags changes the film's bytes.
- (c) May `register` write a tracked `projects/archive-00N-*/catalogue.json` for them, a new committed file in a
  protected directory?

**Recommendation.**
- (a) Yes, outside git.
- (b) No: a sidecar file only.
- (c) Until answered, the untracked `output/<id>/catalogue.local.json` is used. Then yes, once a final is approved, so
  that the approved version's hash is in git.

**Decision (2026-12-22): as recommended, all three.** Taken under the owner's instruction of 2026-12-22 to close every
open item with full autonomy; the owner did not answer this question itself, and can still change the answer.
- (a) `register` derives a preview and a poster for them as for any production; they stay in `output/`, outside git.
- (b) No `fae_*` tags: the validator refuses the opt-in for them (`src/engines/story/validate.ts`).
- (c) Their versions are recorded in the untracked `output/<id>/catalogue.local.json`. When a final is approved, its
  entry is also written to `projects/<id>/catalogue.json`, to be committed; that file holds nothing but finals that were
  approved (`approvedFinals` in `src/pipeline/catalogue.ts`;
  [ADR-040](../production/adr/ADR-040-output-catalogue.md)). No run writes it.
- `fae catalogue backfill` still refuses them ("is a protected production: its catalogue is not backfilled").

No approval was made for this decision, and no ARCHIVE production is run by an agent: none has a committed catalogue
yet.

## P6-O3. Default frame retention at final quality

**Question.** When final quality keeps its Three.js frames, how long should they stay?
- `until-shot-verified`: a shot's frames are released once its encode is verified (about 1.8 GB peak per film);
- `until-delivered`: they stay until the film is delivered (about 5 to 6 GB per film). This would allow a lossless
  master made from the frames later.

**Recommendation.** `until-shot-verified`.

**Until decided.**
- `config/render.json` sets `frames.persist` to `png` for every tier since 2026-12-21 (the WP11 activation), so
  Three.js frames are kept while a shot renders and encoded from files.
- `frames.retain` is `until-shot-verified`, the schema's default (`src/core/config.ts`;
  [ADR-037](../production/adr/ADR-037-frame-persistence.md),
  [ADR-043](../production/adr/ADR-043-resources-retention.md)).
- One run can stream its frames instead with `--frames none` (recorded as a downgrade).

**What waits on it.** The retention value of the activated tiers. Work package 11 ran the frame gates and measured
the activation twice. The first attempt switched no tier on: the intermediate of kept frames did not equal the
streamed one (the frames were the same; the two encodes used different x264 arguments on an AVX-512 CPU;
[ADR-037](../production/adr/ADR-037-frame-persistence.md), amendment 2026-12-20). Render 2.6.1 gave the streamed
encode the arguments of the encode from kept frames, and the second attempt passed at draft, preview, high and final on
ARCHIVE 001, 002 and 003, so every tier keeps its frames since 2026-12-21 (ADR-037, amendment 2026-12-21) with the
recommended retention, `until-shot-verified`, which stays in force until the owner decides. The measured kept sets
were 218 to 420 MB per 102-frame shot at final.

## Owner action: films in public CI artifacts (security O5 and O8)

**Question.** The repository is public. May the `delivery` job's Actions artifacts carry draft or final films? Anyone
can download them for 7 days. And does unreleased creative material stay in a public repository? The owner records
the answers as security owner actions O5 (public artifacts) and O8 (what should be public) in
[../security/PUBLIC_REPOSITORY_SECURITY.md](../security/PUBLIC_REPOSITORY_SECURITY.md).

**Until decided.**
- No film goes into a public artifact. The `delivery` job uploads the film package only from a private repository.
  From a public one it uploads the delivery record, `manifest.json` and the QC report, never the film.
- The film in the T-github-artifact test is therefore BLOCKED (public repository)
  ([ADR-041](../production/adr/ADR-041-delivery-transports.md),
  [../production/SCENARIO_H.md](../production/SCENARIO_H.md)).
- The older `draft-film` job uploads its QC report only (since 2026-12-22; `tests/ci-workflow.test.ts` refuses an
  upload of a film outside the private-repository step).

## Dependency updates of pull requests 11 to 14

**Who decided, and when.** On 2026-12-22 the owner instructed the working session to leave nothing of this stage
unresolved and gave it full autonomy for that. The session took this decision under that instruction; the owner did
not judge the single updates.

**Decision.** The four Dependabot updates are not taken, and the pull requests are closed without merging (11 on
2026-12-20, the others on 2026-12-22). The reasons are the measurements in
[../DEPENDENCIES.md](../DEPENDENCIES.md#upgrades-deliberately-not-taken-as-of-this-release):

- `playwright` stays at 1.63.0, the version of the Chromium build that cloud sessions have (pull request 11);
- `typescript` stays at 5.9.3: 7.0.2 fails the typecheck (pull request 12);
- `opentype.js` stays at 1.3.4: with 2.0.2 the fonts do not load and the caption layout changes (pull request 13);
- `@types/node` stays at the Node 22 types: the 26 types accept calls that Node 22 does not have (pull request 14).

**What it means for the review findings.** The findings on these pull requests (P11-1, P12-1, P12-2, P13-1, P13-2,
P14-1 and P14-2 in [../reviews/GRAPHIFY_LEDGER.md](../reviews/GRAPHIFY_LEDGER.md)) are true of the closed heads and
never reached `main`. They are not fixed; they are settled by not taking the updates.

**When to look again.** A later major version is adopted in a change of its own, with the check that the row of
DEPENDENCIES.md asks for.

## Hand-held equipment in the physics engine (EQUIPMENT-HAND)

**Who decided, and when.** The working session, in the close-out of Stage III Part VI (global stage 4), under the
owner's instruction of 2026-12-22 to leave nothing of this stage unresolved. It is an engineering decision; the owner
did not judge it.

**Decision.** The physics engine gets no grasp of its own. The interaction engine holds objects
([../motion/INTERACTION.md](../motion/INTERACTION.md)); the attachment contract keeps the hand region as the interface
([../physics/EQUIPMENT_ATTACHMENT.md](../physics/EQUIPMENT_ATTACHMENT.md)).

## Not an owner decision

Scenario H's final-tier run needs an approved script. The agent records that approval only on a scratch copy of the
testbed, with `FAE_OPERATOR=claude-agent` and the note "technical test fixture on a scratch copy; not an owner
approval". Test fixtures need no owner approval. The record is never committed, and every report states it for what it
is ([../production/SCENARIO_H.md](../production/SCENARIO_H.md)).

## Related

- [../production/README.md](../production/README.md#open-owner-decisions): the same three decisions, from the production
  side.
- [STAGE1_DECISIONS.md](STAGE1_DECISIONS.md) and [PART4_DECISIONS.md](PART4_DECISIONS.md): the earlier decision
  records.
- [../GLOBAL_ROADMAP.md](../GLOBAL_ROADMAP.md): Stage III Part VI's status in global stage 4.
