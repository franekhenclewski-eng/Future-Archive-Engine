/**
 * Production-path character sequence probe (Stage III Part VI, global stage 4; X10;
 * docs/production/CHARACTER_CARRYOVER.md, the "production path" row). What a Cycles shot really draws of its
 * characters (the renderer's own skinning of the cinematic identities), measured frame by frame on a complete shot,
 * without rendering.
 *
 *   npx tsx src/cli/character-sequence.ts <project> <shot>… [--quality draft|preview|high|final] [--seed 1] [--out <dir>]
 *
 * For each shot: the scene contract a Cycles render of that shot writes (the Three.js runtime samples every frame;
 * needs Chromium), then tests/blender/character_sequence_probe.py in the `production` Blender (config/blender.json),
 * which builds the contract's characters exactly as render_contract.py does and hashes the evaluated vertex positions
 * of every object a character draws in a render (render-visible meshes, curves and text, at the render's subdivision
 * levels) at each frame in order, in a seeded random order and in order after a scene reset, with the adjacent-frame
 * vertex, bone, root and rigid-helmet steps. The verdict of the pre-registered rule (sequenceVerdict below) goes with
 * the numbers into <out>/<shot>.json (default output/_scratch/part6-char/sequence/; FAE_OUTPUT_DIR moves output/).
 * Exit 0 only when every shot passes: 1 when a shot fails or is not tested (shotsExitCode).
 *
 * Validation only: nothing here renders, approves or records a run, and it refuses the protected productions
 * (ARCHIVE 001–003); run it on a testbed or a scratch copy (FAE_PROJECTS_DIR + FAE_OUTPUT_DIR).
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseProductionSpec } from '../core/schema.js';
import { buildTimeline } from '../core/timeline.js';
import { paths, projectDir } from '../core/paths.js';
import { Logger } from '../core/logger.js';
import { loadRenderConfig } from '../core/config.js';
import { PROTECTED_PRODUCTIONS } from '../core/delivery.js';
import { QUALITY, QUALITY_ORDER, type QualityName } from '../engines/render/index.js';
import { RuntimeSession, ensureRuntimeBuilt } from '../engines/render/host/index.js';
import { buildSceneContract, findBlender, profileFor, runBlender } from '../engines/cycles/index.js';

/** The probe script (under tests/: a measurement, not part of the adapter whose files key every Cycles frame). */
export const PROBE_SCRIPT = path.join(paths.root, 'tests', 'blender', 'character_sequence_probe.py');

/** A bone step below this (m) counts as bones at rest: the vertex step must then stay below it too. */
export const STILL_STEP_M = 1e-6;

/** What the probe writes per character (tests/blender/character_sequence_probe.py). */
export interface ProbeCharacter {
  cast: string;
  identityHash?: string;
  buildCache?: { first?: unknown; afterReset?: unknown };
  /** viewport settings the probe set to the render's before measuring (probe 1.1.0: subdivision levels and the like) */
  renderSettings?: string[];
  objects: Array<{ name: string; vertices: number; rigidHelmet: boolean }>;
  sameObjectsAfterReset?: boolean;
  digests: { inOrder: string[]; randomOrder: string[]; afterReset: string[] };
  /** entry i is the step from frames[i] to frames[i + 1] of the in-order pass (metres) */
  steps: {
    vertexStep: number[];
    vertexAt: Array<[string, number] | null>;
    boneStep: number[];
    rootStep: number[];
    helmetStep: number[];
    /**
     * Probe 2.0.0: the step that the bones of the vertex of `vertexStep` give it by its weights (its own bone, which is the
     * one with most of its weight if the vertex lies at it or at a joined one, else the nearest, and the bones joined to
     * it); the largest step of a vertex that moved further than that (0: every vertex was carried), with the vertex and
     * what its bones gave it;
     * the largest turn of a swinging part's hinge against its bone (degrees; belt pouches, secondary.py); and the bone point
     * of `boneStep`. Absent in older reports: then every step counts as not carried.
     */
    vertexCarried?: Array<number | null>;
    strayStep?: number[];
    strayAt?: Array<[string, number] | null>;
    strayCarried?: Array<number | null>;
    swingDeg?: number[];
    boneAt?: string[];
    /** objects whose evaluated vertex count differs from the frame before (frame: the later frame); no step exists there */
    topologyChanges?: Array<{ frame: number; object: string; from: number; to: number; modifiers?: string[] }>;
  };
}

export interface ProbeReport {
  probe: string;
  blender: string;
  project?: string;
  shot?: string;
  frames: number[];
  seed: number;
  /** the largest turn per frame a swing of secondary.py can make (its amplitude at its natural frequency), degrees */
  swingLimitDeg?: number;
  seconds?: Record<string, number>;
  characters: ProbeCharacter[];
}

export interface CharacterVerdict {
  cast: string;
  /** (a) = (b) = (c) bit for bit at every frame */
  identical: boolean;
  /** frames whose digests differ: in random order (b) or after the reset (c) */
  mismatches: { randomOrder: number[]; afterReset: number[] };
  /** largest helmet step / bone step over the shot (the rigid part's factor), or null without a rigid part */
  rigidFactor: number | null;
  /** largest vertex step / bone step over the shot, frames with moving bones */
  largestFactor: number;
  largestVertexStepMm: number;
  largestVertexStepFrame: number | null;
  largestBoneStepMm: number;
  largestRootStepMm: number;
  /** frames (the later frame of the step) whose vertex step breaks the rule, with the vertex */
  violations: Array<{ frame: number; vertexStepMm: number; boneStepMm: number; factor: number | null; object: string; vertex: number; carriedMm?: number }>;
  /** largest turn of a swinging part's hinge between two frames (degrees), and the frames where it is over its limit */
  largestSwingDeg: number;
  swingViolations: Array<{ frame: number; deg: number }>;
  /** evaluated vertex count changes between adjacent frames, as the probe found them */
  topologyChanges: NonNullable<ProbeCharacter['steps']['topologyChanges']>;
  status: 'PASS' | 'FAIL' | 'NOT TESTED';
  reason: string;
}

export interface SequenceVerdict {
  status: 'PASS' | 'FAIL' | 'NOT TESTED';
  characters: CharacterVerdict[];
}

const mm = (m: number): number => Math.round(m * 1e6) / 1000;

/**
 * The pre-registered rule (docs/production/CHARACTER_CARRYOVER.md): PASS when the three passes agree bit for bit at
 * every frame and no adjacent-frame vertex step is larger than the largest bone step of that frame by a factor above
 * the one measured on a rigid part of the same character (its helmet: the largest helmet step / bone step of the
 * shot), unless the vertex was carried: it moved no further than the bones it belongs to give it by its weights (CF11:
 * bone steps are read at heads and tails, and a sole or a knee guard beyond the last of them turns on a longer lever than
 * the helmet; a weight on a bone the vertex does not lie at never excuses a step). A part that swings on a hinge (a belt
 * pouch, secondary.py) is not carried by bones alone: its hinge may turn by at most what a swing of its amplitude at its
 * natural frequency turns in a frame (CF10).
 *
 * Frames whose bones are at rest (bone step below STILL_STEP_M) need a vertex step below it too. A failure names the
 * frame and the vertex; nothing is smoothed. An object whose evaluated vertex count changes between two frames has no
 * vertex step there, so the step rule cannot hold for it: that is a FAIL naming the frame, the object and both counts. A
 * character without a rigid helmet part has no reference factor: its step rule is NOT TESTED (the digest and topology
 * rules still apply).
 */
export function sequenceVerdict(report: ProbeReport): SequenceVerdict {
  const characters = report.characters.map((c): CharacterVerdict => {
    const { inOrder, randomOrder, afterReset } = c.digests;
    const n = report.frames.length;
    const s = c.steps;
    // every pass has a digest per frame, and the in-order pass a step between every two adjacent frames: a step the
    // report lacks was never checked, so it cannot pass
    const lengthsOk =
      inOrder.length === n &&
      randomOrder.length === n &&
      afterReset.length === n &&
      [s.vertexStep, s.vertexAt, s.boneStep, s.rootStep, s.helmetStep, s.strayStep, s.strayAt, s.strayCarried, s.swingDeg].every((a) => a === undefined || a.length === Math.max(0, n - 1));
    const mismatches = {
      randomOrder: report.frames.filter((_, i) => randomOrder[i] !== inOrder[i]),
      afterReset: report.frames.filter((_, i) => afterReset[i] !== inOrder[i]),
    };
    const identical = lengthsOk && !mismatches.randomOrder.length && !mismatches.afterReset.length && c.sameObjectsAfterReset !== false;
    let rigid: number | null = null;
    if (c.objects.some((o) => o.rigidHelmet)) for (let i = 0; i < s.boneStep.length; i++) if (s.boneStep[i] >= STILL_STEP_M) rigid = Math.max(rigid ?? 0, s.helmetStep[i] / s.boneStep[i]);
    let largestFactor = 0,
      largestStep = 0,
      largestAt: number | null = null;
    const violations: CharacterVerdict['violations'] = [];
    for (let i = 0; i < s.vertexStep.length; i++) {
      const v = s.vertexStep[i],
        b = s.boneStep[i];
      if (v > largestStep) {
        largestStep = v;
        largestAt = report.frames[i + 1];
      }
      const moving = b >= STILL_STEP_M;
      const factor = moving ? v / b : null;
      if (factor !== null) largestFactor = Math.max(largestFactor, factor);
      // what no bone carried (every step, in a report that does not say)
      const stray = s.strayStep ? s.strayStep[i] : v;
      const broken = moving ? rigid !== null && stray / b > rigid : stray >= STILL_STEP_M;
      if (broken) {
        const at = (s.strayStep ? s.strayAt?.[i] : s.vertexAt[i]) ?? ['?', -1];
        const own = s.strayStep ? s.strayCarried?.[i] : undefined;
        violations.push({
          frame: report.frames[i + 1],
          vertexStepMm: mm(stray),
          boneStepMm: mm(b),
          factor: moving ? Math.round((stray / b) * 1000) / 1000 : null,
          object: at[0],
          vertex: at[1],
          ...(typeof own === 'number' ? { carriedMm: mm(own) } : {}),
        });
      }
    }
    const swing = s.swingDeg ?? [];
    const swingLimit = report.swingLimitDeg ?? 0;
    const deg = (x: number): number => Math.round(x * 1000) / 1000;
    const swingViolations = swing.flatMap((x, i) => (x > swingLimit ? [{ frame: report.frames[i + 1], deg: deg(x) }] : []));
    const base = {
      cast: c.cast,
      identical,
      mismatches,
      rigidFactor: rigid === null ? null : Math.round(rigid * 1000) / 1000,
      largestFactor: Math.round(largestFactor * 1000) / 1000,
      largestVertexStepMm: mm(largestStep),
      largestVertexStepFrame: largestAt,
      largestBoneStepMm: mm(Math.max(0, ...s.boneStep)),
      largestRootStepMm: mm(Math.max(0, ...s.rootStep)),
      violations,
      largestSwingDeg: deg(Math.max(0, ...swing)),
      swingViolations,
      topologyChanges: s.topologyChanges ?? [],
    };
    if (!identical) {
      const what = !lengthsOk
        ? `a pass is missing frames (${n} frames: digests ${inOrder.length} / ${randomOrder.length} / ${afterReset.length}, steps ${s.vertexStep.length})`
        : c.sameObjectsAfterReset === false
          ? 'the rebuilt scene draws other objects'
          : `digests differ: random order at ${mismatches.randomOrder.length}, after the reset at ${mismatches.afterReset.length} frame(s)`;
      return { ...base, status: 'FAIL', reason: what };
    }
    if (base.topologyChanges.length) {
      const t = base.topologyChanges[0];
      const objects = [...new Set(base.topologyChanges.map((x) => x.object))];
      return {
        ...base,
        status: 'FAIL',
        reason: `the evaluated vertex count changes between frames ${base.topologyChanges.length} time(s) on ${objects.join(', ')}; first at frame ${t.frame}: ${t.object} ${t.from} → ${t.to} vertices`,
      };
    }
    if (violations.length) {
      const v = violations[0];
      return {
        ...base,
        status: 'FAIL',
        reason: `${violations.length} step(s) over the rule; first at frame ${v.frame}: ${v.object} vertex ${v.vertex} moved ${v.vertexStepMm} mm against a bone step of ${v.boneStepMm} mm${v.carriedMm === undefined ? '' : ` (its bones carry it ${v.carriedMm} mm)`}`,
      };
    }
    if (swingViolations.length)
      return {
        ...base,
        status: 'FAIL',
        reason: `a swinging part turns ${swingViolations[0].deg}° at frame ${swingViolations[0].frame}, more than its swing can in a frame (${deg(swingLimit)}°); ${swingViolations.length} frame(s)`,
      };
    if (rigid === null) return { ...base, status: 'NOT TESTED', reason: 'identical in all three passes; no rigid helmet part to measure the step rule against' };
    const within = largestFactor <= rigid ? `within the helmet's ${base.rigidFactor}` : `over the helmet's ${base.rigidFactor}, on vertices that their bone carries`;
    return { ...base, status: 'PASS', reason: `identical in all three passes; largest factor ${base.largestFactor} ${within}` };
  });
  const status = characters.some((c) => c.status === 'FAIL') ? 'FAIL' : characters.length && characters.every((c) => c.status === 'PASS') ? 'PASS' : 'NOT TESTED';
  return { status, characters };
}

/**
 * The command's exit code: 0 only when there is a shot and every shot passes. A shot that fails, or whose step rule
 * could not be tested (NOT TESTED), is not a pass and exits 1, so a script never reads it as one.
 */
export function shotsExitCode(statuses: ReadonlyArray<SequenceVerdict['status']>): 0 | 1 {
  return statuses.length > 0 && statuses.every((st) => st === 'PASS') ? 0 : 1;
}

/** Refuses the protected productions: their spec files are read by pure tests and read-only commands only. */
export function refuseProtected(project: string): void {
  if ((PROTECTED_PRODUCTIONS as readonly string[]).includes(project))
    throw new Error(`character-sequence: ${project} is a protected production; probe a testbed or a scratch copy (FAE_PROJECTS_DIR + FAE_OUTPUT_DIR)`);
}

const USAGE = 'usage: character-sequence <project> <shot>… [--quality draft|preview|high|final] [--seed 1] [--out <dir>]';
const OPTIONS = ['--quality', '--seed', '--out'];

/**
 * The command line. An unknown, repeated or empty option is refused (as bench-render does): a probe that ran with a
 * default the caller did not ask for would record a verdict of another measurement.
 */
export function parse(argv: string[]): { project: string; shots: string[]; quality: QualityName; seed: number; out: string } {
  const given = new Map<string, string>();
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      positional.push(a);
      continue;
    }
    if (!OPTIONS.includes(a)) throw new Error(`unknown option ${a}; ${USAGE}`);
    const value = argv[++i];
    if (!value || value.startsWith('--')) throw new Error(`${a} needs a value; ${USAGE}`);
    if (given.has(a)) throw new Error(`${a} is given twice; ${USAGE}`);
    given.set(a, value);
  }
  const [project, ...shots] = positional;
  if (!project || !shots.length) throw new Error(USAGE);
  const quality = (given.get('--quality') ?? 'draft') as QualityName;
  if (!QUALITY_ORDER.includes(quality)) throw new Error(`--quality: one of ${QUALITY_ORDER.join(', ')}`);
  const seed = Number(given.get('--seed') ?? 1);
  if (!Number.isInteger(seed)) throw new Error('--seed: a whole number');
  return { project, shots, quality, seed, out: path.resolve(given.get('--out') ?? path.join(paths.output, '_scratch', 'part6-char', 'sequence')) };
}

async function main(): Promise<number> {
  const a = parse(process.argv.slice(2));
  refuseProtected(a.project);
  const log = new Logger('character-sequence');
  const spec = parseProductionSpec(JSON.parse(fs.readFileSync(path.join(projectDir(a.project), 'project.json'), 'utf8')));
  refuseProtected(spec.id);
  const timeline = buildTimeline(spec);
  const shots = a.shots.map((id) => {
    const shot = spec.shots.find((s) => s.id === id);
    if (!shot) throw new Error(`${a.project} has no shot ${id}`);
    return shot;
  });
  const cfg = loadRenderConfig();
  const found = findBlender(cfg);
  if (!found.install) throw new Error(`no production Blender: ${found.tried.join('; ') || 'none found'} (scripts/setup-blender.sh)`);
  const blender = found.install;
  const profile = profileFor(cfg, a.quality);
  fs.mkdirSync(a.out, { recursive: true });
  await ensureRuntimeBuilt(log);
  const session = await RuntimeSession.open(QUALITY[a.quality], log);
  const statuses: Array<SequenceVerdict['status']> = [];
  try {
    for (const shot of shots) {
      const dir = path.join(a.out, shot.id);
      const t0 = Date.now();
      const built = await buildSceneContract({ session, spec, shot, timing: timeline.shots.find((s) => s.id === shot.id)!, threeQuality: QUALITY[a.quality], profile, device: 'cpu', dir });
      const contractS = (Date.now() - t0) / 1000;
      const raw = path.join(dir, 'probe.json');
      const t1 = Date.now();
      const run = await runBlender(blender.path, PROBE_SCRIPT, [built.file, raw, '--seed', String(a.seed)], { onLine: (l) => /^(Traceback|Error|FAE_WARN)/.test(l) && log.warn(l.slice(0, 300)) });
      if (run.code !== 0 || !fs.existsSync(raw)) throw new Error(`probe of ${shot.id} failed (Blender exit ${run.code}): ${run.lines.slice(-8).join(' | ')}`);
      const report = JSON.parse(fs.readFileSync(raw, 'utf8')) as ProbeReport;
      const verdict = sequenceVerdict(report);
      const file = path.join(a.out, `${shot.id}.json`);
      const record = { project: spec.id, shot: shot.id, quality: a.quality, blender: blender.version, contractSeconds: contractS, probeSeconds: (Date.now() - t1) / 1000, verdict, probe: report };
      fs.writeFileSync(file, JSON.stringify(record, null, 1) + '\n');
      statuses.push(verdict.status);
      console.log(`${shot.id}: ${verdict.status} (${report.frames.length} frames, ${report.characters.length} character(s)) → ${path.relative(process.cwd(), file)}`);
      for (const c of verdict.characters)
        console.log(
          `  ${c.cast}: ${c.status}: ${c.reason}; largest vertex step ${c.largestVertexStepMm} mm at frame ${c.largestVertexStepFrame}, bone ${c.largestBoneStepMm} mm, root ${c.largestRootStepMm} mm, factor ${c.largestFactor} (helmet ${c.rigidFactor ?? 'none'})`,
        );
    }
  } finally {
    await session.close();
  }
  return shotsExitCode(statuses);
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  main().then(
    (code) => process.exit(code),
    (e) => {
      console.error(e instanceof Error ? e.message : e);
      process.exit(1);
    },
  );
}
