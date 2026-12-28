/**
 * Visual QC coverage map (docs/production/VISUAL_QC.md): every item of the brief's frame-level (§10.1) and temporal
 * (§10.2) validation lists, with the detectors that check it, where they run, how far they decide it, and where a person
 * looks for the rest; and the nine Part V carryover items with the register that records their real validation path.
 *
 * The map cannot rot: tests/visual-qc-coverage.test.ts checks that every brief item is here, that every detector it
 * names exists in the code (a shot-QC finding, a film QC check, a video check, a preflight check, a field of the frame
 * validation, an exported function, a validator rule, a tool), and that an item not decided by its detectors says why.
 *
 * Data only: nothing here runs a check.
 */

/** Where a detector runs: on the spec, in the runtime scene, on a shot's frames, on the film, or in a validation engine. */
export type CoverageLevel = 'spec' | 'runtime' | 'frames' | 'film' | 'validation-engine';

/**
 * What a detector id names, and where the test finds it:
 *  - `shot-qc`: a finding of analyseShot (src/engines/qc/shot-qc.ts), e.g. `blank-frame`;
 *  - `qc`: a film QC check id (CheckResult.id) of the QC stage;
 *  - `video`: a check of validateVideo (VIDEO_CHECKS);
 *  - `preflight`: a PREFLIGHT_CHECKS id;
 *  - `frames`: a field of validateSequence's result (src/lib/media/frames.ts);
 *  - `not-automated`: an entry of shot QC's NOT_AUTOMATED list (always sent to a person);
 *  - `function`: an export `id` of the module `file`;
 *  - `rule`: a validator rule of `file`, named by the words of its message;
 *  - `test`: a test file that checks the property on every `npm run check` (where its tools exist), by its path;
 *  - `tool`: a command-line tool a person or a run starts, by its path.
 */
export type DetectorSource = 'shot-qc' | 'qc' | 'video' | 'preflight' | 'frames' | 'not-automated' | 'function' | 'rule' | 'test' | 'tool';

export interface Detector {
  source: DetectorSource;
  id: string;
  /** the module of a `function` or `rule` */
  file?: string;
  level: CoverageLevel;
  /** runs outside production QC (a measurement or tool a person or a test runs); the reason is in the entry */
  reportOnly?: true;
}

export interface CoverageEntry {
  /** stable slug */
  id: string;
  brief: '10.1' | '10.2';
  /** the item in the brief's words */
  item: string;
  detectors: Detector[];
  /** yes: the detectors decide it; partial: they decide part of it, a person the rest; no: only inspection */
  automated: 'yes' | 'partial' | 'no';
  /** a person has to look even when the detectors pass */
  humanReview: boolean;
  /** where a person looks */
  inspection: string;
  /** why it is not fully automated (required unless `automated` is yes) */
  reason?: string;
}

const shotQc = (id: string): Detector => ({ source: 'shot-qc', id, level: 'frames' });
const qc = (id: string, level: CoverageLevel = 'film'): Detector => ({ source: 'qc', id, level });
const video = (id: string): Detector => ({ source: 'video', id, level: 'film' });
const frames = (id: string): Detector => ({ source: 'frames', id, level: 'frames' });
const fn = (file: string, id: string, level: CoverageLevel, reportOnly?: true): Detector => ({ source: 'function', file, id, level, ...(reportOnly ? { reportOnly } : {}) });
const rule = (file: string, id: string): Detector => ({ source: 'rule', file, id, level: 'spec' });
const test = (id: string, level: CoverageLevel): Detector => ({ source: 'test', id, level });
const tool = (id: string, level: CoverageLevel): Detector => ({ source: 'tool', id, level, reportOnly: true });
const notAutomated = (id: string): Detector => ({ source: 'not-automated', id, level: 'frames' });

const SHEET = 'the shot-QC sheet (src/cli/shot-qc.ts) and the film contact sheet; what was seen goes into the visual evidence register';

/** The fourteen frame-level items of the brief (§10.1) and the thirteen temporal ones (§10.2), in its order. */
export const VISUAL_QC_COVERAGE: readonly CoverageEntry[] = Object.freeze([
  // ---------------------------------------------------------------- §10.1 frame-level validation
  {
    id: 'missing-frames',
    brief: '10.1',
    item: 'Missing frames',
    detectors: [frames('missing'), qc('shots'), video('frames')],
    automated: 'yes',
    humanReview: false,
    inspection: 'none needed: kept frames are counted before the encode, intermediates and the film by frame count',
  },
  {
    id: 'corrupted-frames',
    brief: '10.1',
    item: 'Corrupted frames',
    detectors: [frames('corrupt'), shotQc('corrupt-frame'), qc('decode'), video('decode')],
    automated: 'yes',
    humanReview: false,
    inspection: 'none needed: a damaged PNG is re-rendered, a glitch frame is a hard failure of shot QC',
  },
  {
    id: 'resolution',
    brief: '10.1',
    item: 'Incorrect resolution',
    detectors: [frames('stale'), qc('format'), video('resolution')],
    automated: 'yes',
    humanReview: false,
    inspection: 'none needed: the frame-set size is part of its key, the film is probed',
  },
  {
    id: 'colour-changes',
    brief: '10.1',
    item: 'Unexpected color changes',
    detectors: [shotQc('colour-shift'), qc('colour'), fn('src/pipeline/reference-library.ts', 'compareToReference', 'frames')],
    automated: 'partial',
    humanReview: true,
    inspection: SHEET,
    reason:
      'a colour shift between frames and the colour tags of the file are measured; whether a colour is the intended one is known only against a reference render (the reference library), so a new scene needs a person',
  },
  {
    id: 'black-empty',
    brief: '10.1',
    item: 'Black or empty frames',
    detectors: [shotQc('blank-frame'), shotQc('exposure-black'), qc('blank-frames'), qc('exposure')],
    automated: 'yes',
    humanReview: false,
    inspection: 'none needed outside the declared flash and fade windows',
  },
  {
    id: 'rendering-artifacts',
    brief: '10.1',
    item: 'Rendering artifacts',
    detectors: [shotQc('fireflies'), shotQc('grain'), shotQc('shimmer'), shotQc('popping'), shotQc('missing-texture')],
    automated: 'partial',
    humanReview: true,
    inspection: SHEET,
    reason: 'each detector measures its artefact, but a pixel cannot tell a specular glint from a firefly or fast motion from popping: those findings are marked humanReview',
  },
  {
    id: 'missing-assets',
    brief: '10.1',
    item: 'Missing assets',
    detectors: [
      rule('src/engines/story/validate.ts', 'unknown prop asset'),
      { source: 'preflight', id: 'characters.bodies', level: 'spec' },
      { source: 'preflight', id: 'characters.identities', level: 'spec' },
      qc('character-contract', 'runtime'),
      qc('scene', 'runtime'),
      shotQc('missing-texture'),
      qc('cycles-adapter', 'runtime'),
    ],
    automated: 'partial',
    humanReview: true,
    inspection: SHEET,
    reason:
      'the spec validator and preflight refuse unknown assets and missing generated bodies, QC `character-contract` fails on a cast member that could not be prepared, and QC `scene` reports what the Three.js runtime could not build; for a Cycles shot the scene check reads the diagnostics the Cycles render returns, which must be real (not placeholders) for it to mean anything, and an asset drawn wrongly but present is visible only to a person',
  },
  {
    id: 'character-appearance',
    brief: '10.1',
    item: 'Incorrect character appearance',
    detectors: [qc('character-contract', 'runtime'), qc('continuity', 'runtime'), qc('cycles-identity', 'runtime'), qc('framing', 'runtime')],
    automated: 'partial',
    humanReview: true,
    inspection: 'character close-ups and the contact sheet, recorded in the visual evidence register (kind character-closeup)',
    reason:
      'every cast member is prepared through the character contract (each substitution listed), has one identity hash over the run (`continuity`) and, in Cycles, the hash of the library identity, and the runtime checks that faces are visible where the shot needs them; whether a character looks right is not measurable from pixels',
  },
  {
    id: 'material-failures',
    brief: '10.1',
    item: 'Material failures',
    detectors: [shotQc('missing-texture'), notAutomated('materials'), tool('src/cli/reference-library.ts', 'frames')],
    automated: 'partial',
    humanReview: true,
    inspection: 'renderer and reference comparisons (lookref, parity), recorded in the visual evidence register',
    reason: 'a missing texture shows as magenta and is caught; a material looks wrong only against its intended reference (reference-library check), otherwise a person judges it',
  },
  {
    id: 'lighting-failures',
    brief: '10.1',
    item: 'Lighting failures',
    detectors: [qc('exposure'), shotQc('exposure-dark'), shotQc('exposure-crushed'), shotQc('exposure-blown'), shotQc('exposure-unreadable'), shotQc('clipping'), shotQc('exposure-jump')],
    automated: 'yes',
    humanReview: false,
    inspection: 'lighting comparisons in the visual evidence register for a new look or rig',
  },
  {
    id: 'camera-errors',
    brief: '10.1',
    item: 'Camera errors',
    detectors: [
      rule('src/engines/story/validate.ts', 'is outside the lens grammar'),
      qc('framing', 'runtime'),
      shotQc('focus'),
      fn('src/engines/qc/camera-continuity.ts', 'cameraContinuity', 'runtime', true),
    ],
    automated: 'partial',
    humanReview: true,
    inspection: SHEET,
    reason:
      "lens grammar, subject framing, focus and jumps of the camera are measured (cameraContinuity is report-only until its activation gate is met); whether a composition works is a person's judgement",
  },
  {
    id: 'geometry-intersections',
    brief: '10.1',
    item: 'Geometry intersections',
    detectors: [
      notAutomated('intersections'),
      fn('src/engines/story/ground.ts', 'groundIssues', 'spec'),
      fn('src/pipeline/staging.ts', 'reachIssues', 'spec'),
      fn('src/engines/story/locomotion.ts', 'locomotionIssues', 'spec'),
      fn('src/engines/story/furniture.ts', 'furnitureIssues', 'spec'),
      qc('foot-contact', 'runtime'),
      qc('cycles-contact', 'runtime'),
      tool('src/cli/foot-contact.ts', 'runtime'),
    ],
    automated: 'partial',
    humanReview: true,
    inspection: SHEET,
    reason:
      'penetration is a 3D property that pixels do not show; only the contacts the system measures are checked (planned footprints and drawn feet against the floor, planned feet against the furniture of the set, reach to a target, fingertip contact in Cycles); intersections other than foot/floor (garments, props, hands, bodies) are for a person',
  },
  {
    id: 'transparency',
    brief: '10.1',
    item: 'Unexpected transparency',
    detectors: [fn('src/engines/qc/alpha.ts', 'alphaStats', 'frames', true)],
    automated: 'partial',
    humanReview: true,
    inspection: 'the kept frames of a run with `--frames png`; the share and the worst frame go into the run notes and, when non-zero, the frame into the register',
    reason:
      'alphaStats measures the transparent share of kept RGBA frames but gives no verdict and is not in production QC (report-only until its activation gate is met); streamed frames are encoded without alpha and are not measured',
  },
  {
    id: 'denoising-artifacts',
    brief: '10.1',
    item: 'Denoising artifacts',
    detectors: [shotQc('shimmer'), shotQc('grain'), fn('src/engines/qc/temporal.ts', 'temporalAgainstReference', 'frames'), tool('src/cli/cycles-temporal.ts', 'frames')],
    automated: 'yes',
    humanReview: false,
    inspection: 'none needed beyond shot QC: the Three.js renderer has no denoiser; the Cycles temporal benchmark measures the denoiser against a reference',
  },
  // ---------------------------------------------------------------- §10.2 temporal validation
  {
    id: 'flicker',
    brief: '10.2',
    item: 'Flicker',
    detectors: [shotQc('shimmer'), fn('src/engines/qc/temporal.ts', 'flickerIndex', 'frames')],
    automated: 'yes',
    humanReview: false,
    inspection: 'none needed outside declared intentional effects',
  },
  {
    id: 'sudden-lighting',
    brief: '10.2',
    item: 'Sudden lighting changes',
    detectors: [shotQc('exposure-jump')],
    automated: 'yes',
    humanReview: false,
    inspection: 'none needed outside the declared flash and fade windows (a jump that is not declared is marked humanReview)',
  },
  {
    id: 'identity-changes',
    brief: '10.2',
    item: 'Character identity changes',
    detectors: [qc('continuity', 'runtime'), qc('cycles-identity', 'runtime')],
    automated: 'partial',
    humanReview: true,
    inspection: 'character close-ups across shots, recorded in the visual evidence register',
    reason:
      'within a shot a character is built once, so it cannot change; across shots `continuity` fails when a cast member has two identity hashes in one run, on either backend, and Cycles shots are also checked against the library identity; the hash says which character was drawn, not that it looks the same in every light, which a person judges',
  },
  {
    id: 'geometry-popping',
    brief: '10.2',
    item: 'Geometry popping',
    detectors: [shotQc('popping')],
    automated: 'partial',
    humanReview: true,
    inspection: SHEET,
    reason: 'a 16×16 tile that jumps for one frame is measured, but fast motion can look the same: every popping finding is marked humanReview',
  },
  {
    id: 'lod-popping',
    brief: '10.2',
    item: 'LOD popping',
    detectors: [shotQc('popping')],
    automated: 'partial',
    humanReview: true,
    inspection: SHEET,
    reason:
      'not applicable to a production today: no production renderer switches levels of detail within a shot (the visibility and LOD plan is computed in validation mode only); the image-level net is shot QC popping',
  },
  {
    id: 'hair-instability',
    brief: '10.2',
    item: 'Hair instability',
    detectors: [test('tests/character-detail-dynamics.test.ts', 'validation-engine'), tool('src/cli/detail-hair.ts', 'validation-engine')],
    automated: 'partial',
    humanReview: true,
    inspection: 'hair sequence sheets of the character-detail engine, recorded in the visual evidence register',
    reason:
      'productions draw no simulated hair; the character-detail engine has its own sequence checks (replay, reverse, random access) on validation data, and a static render is not proof of animated stability',
  },
  {
    id: 'deformation-instability',
    brief: '10.2',
    item: 'Deformation instability',
    detectors: [tool('src/cli/deformation.ts', 'validation-engine'), test('tests/deformation-c10.test.ts', 'validation-engine')],
    automated: 'partial',
    humanReview: true,
    inspection: 'deformation measurements (H1, C10) and sequence frames of production shots, recorded in the visual evidence register',
    reason:
      "productions use the renderer's own skinning; the deformation engine measures its correctives on validation tracks (H1 passes for the default stack on the three tracks of its rule since engine 0.7.0; no production uses the engine), and nothing yet measures a rendered production sequence's vertices",
  },
  {
    id: 'contact-discontinuities',
    brief: '10.2',
    item: 'Contact discontinuities',
    detectors: [qc('foot-contact', 'runtime'), tool('src/cli/foot-contact.ts', 'runtime'), test('tests/foot-contact.test.ts', 'runtime'), qc('cycles-contact', 'runtime')],
    automated: 'partial',
    humanReview: true,
    inspection: 'feet and hands in sequence frames of walking and pressing shots, recorded in the visual evidence register',
    reason:
      'the feet are decided by foot-contact: every shot with characters, on either backend, must carry the measurement of its render, judged against the limits of docs/FOOT_CONTACT.md; for hands, Cycles measures fingertip contact and production QC measures nothing on a Three.js film',
  },
  {
    id: 'camera-discontinuities',
    brief: '10.2',
    item: 'Camera discontinuities',
    detectors: [fn('src/engines/qc/camera-continuity.ts', 'cameraContinuity', 'runtime', true)],
    automated: 'partial',
    humanReview: true,
    inspection: SHEET,
    reason: 'cameraContinuity finds jumps and one-frame pops of the camera from runtime samples; report-only until its activation gate is met, and every finding asks a person (a jump can be meant)',
  },
  {
    id: 'missing-duplicated-frames',
    brief: '10.2',
    item: 'Missing or duplicated frames',
    detectors: [shotQc('duplicated-frame'), frames('missing'), qc('shots'), video('frames')],
    automated: 'yes',
    humanReview: false,
    inspection: 'none needed: counts and the frozen-frame detector',
  },
  {
    id: 'temporal-colour-shifts',
    brief: '10.2',
    item: 'Temporal color shifts',
    detectors: [shotQc('colour-shift')],
    automated: 'yes',
    humanReview: false,
    inspection: 'none needed outside declared intentional effects',
  },
  {
    id: 'simulation-resets',
    brief: '10.2',
    item: 'Simulation resets',
    detectors: [test('tests/frame-seek-determinism.test.ts', 'runtime'), qc('frames-deterministic', 'runtime')],
    automated: 'partial',
    humanReview: true,
    inspection: `productions run no simulation and particles are a pure function of shot time; where Chromium is missing, a shot with particles is looked at on ${SHEET}`,
    reason:
      'the test that draws a frame after a seek and compares it with the frame drawn in sequence needs Chromium: it runs in the integration-render job of CI and is skipped where Chromium is missing; a film is warned about only when some of its kept frames were rendered again and drew differently',
  },
  {
    id: 'animation-transitions',
    brief: '10.2',
    item: 'Incorrect animation transitions',
    detectors: [
      rule('src/engines/story/validate.ts', 'has overlapping walk actions'),
      rule('src/engines/story/validate.ts', 'recoils while still walking'),
      rule('src/engines/character/gait/sitting.ts', 'is over before the character stands'),
      rule('src/engines/character/gait/acting.ts', 'overlaps a walk'),
      shotQc('popping'),
    ],
    automated: 'partial',
    humanReview: true,
    inspection: 'walk start and stop and the press of a testbed film in sequence frames, recorded in the visual evidence register',
    reason: "the validator refuses transitions the animation system cannot draw; whether a drawn transition reads well is a person's judgement",
  },
] satisfies CoverageEntry[]);

/** The Part VI registers that record the carryover items' real validation paths, under docs/production/. */
export const CARRYOVER_DIR = 'docs/production';
export const CARRYOVER_REGISTERS = Object.freeze({
  /** reproduced at head with numbers, command, classification and the gate that would open it */
  character: 'CHARACTER_CARRYOVER.md',
  /** Blender-dependent validation at head, item by item: executed by Blender or not */
  blender: 'BLENDER_VALIDATION.md',
});

export interface CarryoverEntry {
  id: string;
  /** the item in the brief's words */
  item: string;
  register: keyof typeof CARRYOVER_REGISTERS;
  /** the words the register uses for it */
  key: string;
  /** the real path that validates it (the brief: not a compile or a unit test alone) */
  path: string;
  /** code or tests it concerns (paths) */
  subjects: string[];
}

/** The nine Part V carryover items the brief lists under §10.2. */
export const CARRYOVER_COVERAGE: readonly CarryoverEntry[] = Object.freeze([
  {
    id: 'h1',
    item: 'H1 temporal deformation instability',
    register: 'character',
    key: 'H1',
    path: 'the H1 measure on real animation tracks, default and opt-in corrective stacks, and the production-path sequence probe',
    subjects: ['src/cli/deformation.ts', 'docs/deformation/TEMPORAL.md'],
  },
  {
    id: 'c5',
    item: 'C5 garment intersections',
    register: 'character',
    key: 'C5',
    path: 'the garment pipeline on the dressed e2e bodies, default and without correctives',
    subjects: ['tests/physics-garment-regressions.test.ts'],
  },
  {
    id: 'c10',
    item: 'C10 Blender-dependent behavior',
    register: 'blender',
    key: 'C10',
    path: 'the C10 measure in Blender on the 16 bodies, with artefacts made in the same run',
    subjects: ['tests/deformation-c10.test.ts', 'docs/deformation/benchmarks/c10.json'],
  },
  {
    id: 'braid-afro',
    item: 'Braid and afro settling',
    register: 'character',
    key: 'braid',
    path: 'hair sequences of braid and afro with no item, a helmet and a hood, replayed, reversed and in random access',
    subjects: ['tests/character-detail-dynamics.test.ts', 'src/cli/detail-hair.ts'],
  },
  {
    id: 'hood',
    item: 'Hood garment behavior',
    register: 'character',
    key: 'hood',
    path: 'the hood hair sequence on the e2e head export and its rendered views',
    subjects: ['tests/character-detail-dynamics.test.ts', 'src/cli/detail-hair.ts'],
  },
  {
    id: 'elmin',
    item: 'elMin lower-row discontinuity',
    register: 'character',
    key: 'elMin',
    path: 'the jump across elMin on the committed scalp fixture and whether a groom or dynamics point of the e2e sequences reaches it',
    subjects: ['src/engines/character-detail/hair/scalp.ts', 'src/engines/character-detail/hair/dynamics.ts'],
  },
  {
    id: 'hair-surface',
    item: 'Hair-surface measurement consistency',
    register: 'character',
    key: 'hair-surface',
    path: 'both edges of the hair surface measured against the stated contract',
    subjects: ['tests/character-detail-hair-surfaces.test.ts'],
  },
  {
    id: 'torso-groom',
    item: 'Torso-collider groom behavior',
    register: 'character',
    key: 'torso',
    path: 'a pinned torso-groom case at 120 guides on the body export',
    subjects: ['src/engines/character-detail/hair/torso.ts', 'tests/character-detail-hair-surfaces.test.ts'],
  },
  {
    id: 'appearance-request',
    item: 'Request-level state isolation in appearanceRequest',
    register: 'character',
    key: 'appearanceRequest',
    path: 'two requests built in one process give the same result as each alone',
    subjects: ['src/engines/character/system/appearance.ts', 'tests/appearance.test.ts'],
  },
] satisfies CarryoverEntry[]);
