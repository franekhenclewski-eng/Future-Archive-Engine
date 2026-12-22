/**
 * Visual QC coverage map (src/engines/qc/coverage.ts): every item of the brief's frame-level (§10.1) and temporal
 * (§10.2) lists is in the map once, in the brief's order; every detector it names exists in the code; an item its
 * detectors do not decide says why; the nine Part V carryover items point at a register and at code that exists. A
 * made-up detector of every kind is caught (negative control), so the map cannot rot silently.
 *
 * The film QC check ids and the shot-QC finding ids have no exported list: they are read from the modules that emit
 * them (the same files production QC runs), so renaming a check there fails this test. The two character checks of
 * production QC are exported constants and are imported.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CARRYOVER_COVERAGE, CARRYOVER_DIR, CARRYOVER_REGISTERS, NOT_AUTOMATED, VIDEO_CHECKS, VISUAL_QC_COVERAGE, type CoverageEntry, type Detector } from '../src/engines/qc/index.js';
import { CHARACTER_CONTRACT_CHECK_ID } from '../src/pipeline/character-qc.js';
import { CONTINUITY_CHECK_ID } from '../src/pipeline/continuity.js';
import { PREFLIGHT_CHECKS } from '../src/pipeline/preflight.js';
import { validateSequence } from '../src/lib/media/frames.js';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const read = (f: string) => fs.readFileSync(path.join(REPO, f), 'utf8');

const BRIEF_10_1 = [
  'Missing frames',
  'Corrupted frames',
  'Incorrect resolution',
  'Unexpected color changes',
  'Black or empty frames',
  'Rendering artifacts',
  'Missing assets',
  'Incorrect character appearance',
  'Material failures',
  'Lighting failures',
  'Camera errors',
  'Geometry intersections',
  'Unexpected transparency',
  'Denoising artifacts',
];
const BRIEF_10_2 = [
  'Flicker',
  'Sudden lighting changes',
  'Character identity changes',
  'Geometry popping',
  'LOD popping',
  'Hair instability',
  'Deformation instability',
  'Contact discontinuities',
  'Camera discontinuities',
  'Missing or duplicated frames',
  'Temporal color shifts',
  'Simulation resets',
  'Incorrect animation transitions',
];
const BRIEF_CARRYOVER = [
  'H1 temporal deformation instability',
  'C5 garment intersections',
  'C10 Blender-dependent behavior',
  'Braid and afro settling',
  'Hood garment behavior',
  'elMin lower-row discontinuity',
  'Hair-surface measurement consistency',
  'Torso-collider groom behavior',
  'Request-level state isolation in appearanceRequest',
];

/**
 * The modules that emit film QC checks (CheckResult ids): the QC engine's checks, the shared backend check and each
 * render backend's own checks (src/pipeline/render-backends/, ADR-046), the shot-QC checks, the QC stage.
 */
const RENDER_BACKEND_MODULES = fs
  .readdirSync(path.join(REPO, 'src/pipeline/render-backends'))
  .filter((f) => f.endsWith('.ts'))
  .map((f) => `src/pipeline/render-backends/${f}`);
const QC_SOURCES = ['src/engines/qc/checks.ts', 'src/engines/qc/foot-contact-check.ts', 'src/pipeline/backends.ts', ...RENDER_BACKEND_MODULES, 'src/pipeline/shot-qc.ts', 'src/pipeline/stages/qc.ts'];

/** The character checks every production QC runs (src/pipeline/character-qc.ts `characterChecks`), by their constants. */
const CHARACTER_QC_IDS = [CHARACTER_CONTRACT_CHECK_ID, CONTINUITY_CHECK_ID];

function qcCheckIds(): Set<string> {
  const ids = new Set<string>(CHARACTER_QC_IDS);
  for (const f of QC_SOURCES) {
    const src = read(f);
    for (const m of src.matchAll(/\b(?:ok|warn|fail|notApplicable)\(\s*'([a-z0-9-]+)'/g)) ids.add(m[1]);
    for (const m of src.matchAll(/\bid:\s*'([a-z0-9-]+)'/g)) ids.add(m[1]);
    for (const m of src.matchAll(/\bdeclared\(\s*'[a-z0-9-]+',\s*'([a-z0-9-]+)'/g)) ids.add(m[1]);
  }
  return ids;
}

/** Finding ids of analyseShot: literal `check: '…'` plus `exposure-<verdict>` for each verdict it reports; NOT_AUTOMATED is a list of its own. */
function shotQcIds(): Set<string> {
  const src = read('src/engines/qc/shot-qc.ts');
  const ids = new Set([...src.matchAll(/\bcheck:\s*'([a-z-]+)'/g)].map((m) => m[1]));
  for (const n of NOT_AUTOMATED) ids.delete(n.check);
  const block = src.slice(src.indexOf('const what: Record<string'), src.indexOf('what[exposure.verdict]'));
  for (const m of block.matchAll(/^\s+'?([a-z-]+)'?: \[exposure\./gm)) ids.add(`exposure-${m[1]}`);
  return ids;
}

interface Known {
  'shot-qc': Set<string>;
  qc: Set<string>;
  video: Set<string>;
  preflight: Set<string>;
  frames: Set<string>;
  'not-automated': Set<string>;
}

async function knownDetectors(): Promise<Known> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-coverage-'));
  try {
    const seq = validateSequence(dir, { key: 'k', width: 4, height: 4, total: 2, channels: 'rgba' });
    return {
      'shot-qc': shotQcIds(),
      qc: qcCheckIds(),
      video: new Set(Object.keys(VIDEO_CHECKS)),
      preflight: new Set(PREFLIGHT_CHECKS),
      frames: new Set(Object.keys(seq)),
      'not-automated': new Set(NOT_AUTOMATED.map((n) => n.check)),
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Every detector of these entries that does not exist in the code, as "<entry>: <source> <id>". */
async function detectorProblems(entries: readonly CoverageEntry[], known: Known): Promise<string[]> {
  const out: string[] = [];
  const bad = (e: CoverageEntry, d: Detector, why: string) => out.push(`${e.id}: ${d.source} ${d.id}${d.file ? ` (${d.file})` : ''}: ${why}`);
  for (const e of entries)
    for (const d of e.detectors) {
      if (d.source === 'function') {
        if (!d.file || !fs.existsSync(path.join(REPO, d.file))) bad(e, d, 'no such module');
        else {
          const mod = (await import(path.join(REPO, d.file))) as Record<string, unknown>;
          if (typeof mod[d.id] !== 'function') bad(e, d, 'not an exported function');
        }
      } else if (d.source === 'rule') {
        if (!d.file || !fs.existsSync(path.join(REPO, d.file)) || !read(d.file).includes(d.id)) bad(e, d, 'no rule with these words');
      } else if (d.source === 'tool') {
        if (!fs.existsSync(path.join(REPO, d.id))) bad(e, d, 'no such file');
      } else if (d.source === 'test') {
        if (!d.id.endsWith('.test.ts') || !fs.existsSync(path.join(REPO, d.id))) bad(e, d, 'no such test file');
      } else if (!known[d.source].has(d.id)) bad(e, d, `not a ${d.source} id`);
    }
  return out;
}

describe('visual QC coverage map', () => {
  it('names every item of §10.1 and §10.2 once, in the brief order, with unique ids', () => {
    expect(VISUAL_QC_COVERAGE.filter((e) => e.brief === '10.1').map((e) => e.item)).toEqual(BRIEF_10_1);
    expect(VISUAL_QC_COVERAGE.filter((e) => e.brief === '10.2').map((e) => e.item)).toEqual(BRIEF_10_2);
    expect(VISUAL_QC_COVERAGE).toHaveLength(14 + 13);
    expect(new Set(VISUAL_QC_COVERAGE.map((e) => e.id)).size).toBe(VISUAL_QC_COVERAGE.length);
  });

  it('reads the check ids from the code (the extraction finds checks known to exist)', async () => {
    const k = await knownDetectors();
    for (const id of ['shots', 'decode', 'blank-frames', 'safe-area', 'faststart', 'exposure', 'scene', 'framing', 'cycles-identity', 'cycles-contact', 'shot-qc', 'shot-logs'])
      expect(k.qc.has(id), id).toBe(true);
    for (const id of ['blank-frame', 'corrupt-frame', 'duplicated-frame', 'missing-texture', 'popping', 'colour-shift', 'focus', 'exposure-black', 'exposure-low-key'])
      expect(k['shot-qc'].has(id), id).toBe(true);
    expect(k['shot-qc'].has('intersections')).toBe(false); // a NOT_AUTOMATED entry, not a finding
    expect([...k.frames].sort()).toEqual(expect.arrayContaining(['corrupt', 'extra', 'missing', 'stale']));
  });

  it('the character checks of production QC detect a missing asset or an identity change', () => {
    const uses = (id: string) => VISUAL_QC_COVERAGE.filter((e) => e.detectors.some((d) => d.source === 'qc' && d.id === id)).map((e) => e.id);
    expect(uses(CHARACTER_CONTRACT_CHECK_ID)).toEqual(['missing-assets', 'character-appearance']);
    expect(uses(CONTINUITY_CHECK_ID)).toEqual(['character-appearance', 'identity-changes']);
  });

  it('every detector it names exists', async () => {
    expect(await detectorProblems(VISUAL_QC_COVERAGE, await knownDetectors())).toEqual([]);
  });

  it('negative control: a made-up detector of every kind is caught', async () => {
    const known = await knownDetectors();
    const fake = (d: Detector): CoverageEntry => ({ id: `fake-${d.source}`, brief: '10.1', item: 'x', detectors: [d], automated: 'yes', humanReview: false, inspection: 'x' });
    const made: Detector[] = [
      { source: 'shot-qc', id: 'lens-flare', level: 'frames' },
      { source: 'qc', id: 'teleport', level: 'film' },
      { source: 'video', id: 'bitrate', level: 'film' },
      { source: 'preflight', id: 'tools.blender5', level: 'spec' },
      { source: 'frames', id: 'damaged', level: 'frames' },
      { source: 'not-automated', id: 'hair', level: 'frames' },
      { source: 'function', file: 'src/engines/qc/temporal.ts', id: 'flickerIndexes', level: 'frames' },
      { source: 'function', file: 'src/engines/qc/nowhere.ts', id: 'x', level: 'frames' },
      { source: 'rule', file: 'src/engines/story/validate.ts', id: 'teleports between frames', level: 'spec' },
      { source: 'test', id: 'tests/no-such.test.ts', level: 'runtime' },
      { source: 'tool', id: 'src/cli/no-such-tool.ts', level: 'runtime' },
    ];
    const problems = await detectorProblems(made.map(fake), known);
    expect(problems).toHaveLength(made.length);
    for (const d of made)
      expect(
        problems.some((p) => p.startsWith(`fake-${d.source}: ${d.source} ${d.id}`)),
        `${d.source} ${d.id}`,
      ).toBe(true);
  });

  it('an item its detectors do not decide says why and where a person looks', () => {
    for (const e of VISUAL_QC_COVERAGE) {
      expect(e.inspection.length, e.id).toBeGreaterThan(10);
      if (e.automated !== 'yes' || !e.detectors.length) expect(e.reason?.length ?? 0, `${e.id}: reason`).toBeGreaterThan(40);
      // a measurement outside production QC cannot decide an item on its own
      if (e.detectors.length && e.detectors.every((d) => d.reportOnly)) expect(e.automated, e.id).not.toBe('yes');
      if (e.automated !== 'yes') expect(e.humanReview, e.id).toBe(true);
    }
  });

  it('the two report-only checks of this map are wired where the brief items need them', () => {
    const uses = (fnName: string) => VISUAL_QC_COVERAGE.filter((e) => e.detectors.some((d) => d.source === 'function' && d.id === fnName)).map((e) => e.id);
    expect(uses('cameraContinuity')).toEqual(['camera-errors', 'camera-discontinuities']);
    expect(uses('alphaStats')).toEqual(['transparency']);
    for (const e of VISUAL_QC_COVERAGE) for (const d of e.detectors) if (d.id === 'cameraContinuity' || d.id === 'alphaStats') expect(d.reportOnly, `${e.id} ${d.id}`).toBe(true);
  });
});

describe('Part V carryover items', () => {
  it('names the nine items of the brief once, in its order, each with a register, a validation path and existing subjects', () => {
    expect(CARRYOVER_COVERAGE.map((c) => c.item)).toEqual(BRIEF_CARRYOVER);
    expect(new Set(CARRYOVER_COVERAGE.map((c) => c.id)).size).toBe(9);
    for (const c of CARRYOVER_COVERAGE) {
      expect(Object.keys(CARRYOVER_REGISTERS), c.id).toContain(c.register);
      expect(c.path.length, c.id).toBeGreaterThan(30);
      for (const s of c.subjects) expect(fs.existsSync(path.join(REPO, s)), `${c.id}: ${s}`).toBe(true);
    }
    // C10 is Blender-dependent: its register is the Blender validation one; the rest are the character carryover's
    expect(CARRYOVER_COVERAGE.filter((c) => c.register === 'blender').map((c) => c.id)).toEqual(['c10']);
  });

  it('a register that exists names every item that points at it', () => {
    // the two registers are written by other Part VI packages beside this map; one that is not there yet is not read
    for (const c of CARRYOVER_COVERAGE) {
      const f = path.join(REPO, CARRYOVER_DIR, CARRYOVER_REGISTERS[c.register]);
      if (fs.existsSync(f)) expect(fs.readFileSync(f, 'utf8'), `${c.id} in ${CARRYOVER_REGISTERS[c.register]}`).toContain(c.key);
    }
  });
});
