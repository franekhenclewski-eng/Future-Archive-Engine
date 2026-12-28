/**
 * Hair validation commands of the character detail engine (round B2; validation only, nothing here touches a
 * production). Dispatched from src/cli/detail.ts:
 *
 *   npm run detail -- hair-body <dressed dir|dressed.blend>… [--name <id>] [--out <dir>] [--mode …]      (needs Blender)
 *   npm run detail -- hair-export <head> [--body <body.json>] [--styles all|a,b] [--levels L0,L1,L2,L3,hybrid]
 *                     [--contain hood|helmet] [--out <dir>] [--mode …]
 *   npm run detail -- hair-plan <export dir> <plan.json> (--set validation|calibration|lod | --shots "<spec> …")
 *                     [--hide App_short02] [--gains <table.json>] [--samples 24] [--size 480] [--mode …]
 *   npm run detail -- views <dressed dir|dressed.blend> <plan.json> <out dir> [--mode …]                (needs Blender)
 *   npm run detail -- hair-colour <render dir> [--write <file>] [--next <table.json> --version <x.y.z> [--base <table.json>]
 *                     [--previous <colour.json> [--base-previous <table.json>]] [--tolerance <ΔE>]] [--mode …]
 *   npm run detail -- hair-sequence <head> --style <style> --scenario head-turn|head-turn-rigid|jolt|walk|helmet-off|hood
 *                     --body <body.json> [--frames 0,10,20] [--out <dir>] [--mode …]
 *
 * <head> is a head export by name (output/_detail/head/<name>.json) or path (npm run detail -- head-export).
 *
 * hair-body     runs blender/body_export.py on a dressed character (opened read-only) and writes <out>/<id>-body.json
 *               (fae.character-detail.body-export/1: posed skin, garments and worn equipment around the shoulders,
 *               bone frames, ground) and <out>/<id>-torso.json (hair/torso.ts: the upper body as a radial surface in
 *               the head bone's hair head frame). Default out: output/_detail/hair/body.
 * hair-export   grows the styles' grooms on the head export's scalp (colliders: head surface, neck capsule and, with
 *               --body, the torso surface) and writes every level for blender/detail_views.py in the head bone's local
 *               frame: <style>[-variant]-<level>-strands.json + .f32, -mesh.json, -underlayer.json, and
 *               <style>[-variant]-stats.json: times, counts, clipping of the written children against the colliders
 *               (and the container), strand coverage of the scalp zones seen from four views and roots per cm² (L0;
 *               hair/measures.ts), envelope hairline, see-through and lumpiness (L3), containment before/after and, for
 *               a hood, its clearance to the head skin and the drawn container mesh (<style>-hood-container-mesh.json).
 *               --contain helmet uses the export's helmet shell; --contain hood the hood from the head surface
 *               (collision.ts hoodContainerFromSurface; with --body its hem lies on the torso).
 *               Default out: output/_detail/hair/<head name>.
 * hair-plan     a detail_views.py plan from shot specs `id:style:level:view[:variant][:mesh]` (pipeline.ts) or a named
 *               set (HAIR_SHOT_SETS), with the colour gains of HAIR_RENDER_CALIBRATION or of --gains (a candidate
 *               table while calibrating). Render it with `views`.
 * hair-colour   LOD colour of a render directory: for every `<style>[-variant]-<level>-<view>.png` with the L0 render
 *               of the same style and view and the bald reference `none-<view>.png`, the mean linear colour of the
 *               shared hair pixels and CIE76 ΔE (pipeline.ts lodColour). Prints a table; --write saves it as JSON;
 *               --next writes the next candidate gains table (render-calibration.ts calibrationStep from --base, by
 *               default HAIR_RENDER_CALIBRATION), to plan the next calibration render with --gains; with --previous
 *               (the --write rows of the render before, made with --base-previous) meshes take the affine step;
 *               levels within --tolerance (ΔE, default 1.5) of L0 at both views keep their gains.
 * hair-sequence runs HairDynamics (public API) over a scripted motion of the head export's head, its hair on the shoulders
 *               and the torso of --body (hair-body of the same character) — head-turn (70° yaw on the neck, the body
 *               still), head-turn-rigid (the same yaw with the body carried: a whole-body turn), jolt (30° and 50 mm in two frames), walk (the motion engine's walk on the export's rig), helmet-off
 *               (helmet worn, removed at frame 10), hood (hood up at frame 10, down at frame 40) — and writes the L0
 *               strands of the selected frames in the head bone's local frame (to draw on the rest head: the hair's
 *               motion relative to the head) and <style>-<scenario>.json (frames, head frames in the world, equipment,
 *               deviation from rest, clipping, APPROXIMATION_LABEL). Default out: output/_detail/hair/sequence.
 *
 * Every command that writes files needs a run mode (--mode validation, or FAE_CHARACTER_DETAIL); with the default
 * `disabled` nothing runs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../core/paths.js';
import { readRgb } from '../lib/media/image.js';
// engines through their public entries only (tests/architecture.test.ts); H: the character detail engine, whose entry
// re-exports the hair modules
import * as H from '../engines/character-detail/index.js';
import { APPROXIMATION_LABEL, HAIR_STYLES, boneFrame, positions, readHeadExport, triangles, type HairStyle, type HeadExport, type RigidFrame, type V3 } from '../engines/character-detail/index.js';
import {
  GAITS,
  MAKEHUMAN_MAPPING,
  buildSkeleton,
  footSoles,
  jointBone,
  neutralStance,
  planFootsteps,
  qRotate,
  restPose,
  stanceParams,
  synthesizeLocomotion,
  worldTransforms,
} from '../engines/motion/index.js';

/** What the hair commands need from detail.ts (kept there: they are shared with the other detail commands). */
export interface HairCliContext {
  positional: string[];
  options: Map<string, string>;
  requireWritingMode(): void;
  blendOf(p: string): string;
  blenderBin(): string;
  runOnBlend(bin: string, blend: string, script: string, args: string[], threads: number): Promise<number>;
  headFile(ref: string): string;
}

const LEVELS = ['L0', 'L1', 'L2', 'L3', 'hybrid'] as const;
type Level = (typeof LEVELS)[number];
const REP: Record<Level, Parameters<typeof H.buildRepresentation>[0]> = { L0: 'strands', L1: 'clumps', L2: 'cards', L3: 'shell', hybrid: 'hybrid' };
const ms = (t0: number): number => Math.round((performance.now() - t0) * 10) / 10;
const round = (o: unknown, digits = 4): unknown => JSON.parse(JSON.stringify(o, (_k, v) => (typeof v === 'number' && !Number.isInteger(v) ? Number(v.toPrecision(digits + 2)) : v)));
const listOpt = (c: HairCliContext, key: string, all: readonly string[]): string[] => {
  const v = c.options.get(key);
  if (!v || v === 'all') return [...all];
  const out = v.split(',').filter(Boolean);
  for (const x of out) if (!all.includes(x)) throw new Error(`detail: --${key} ${x}: not one of ${all.join(', ')}`);
  return out;
};
const writeJson = (file: string, o: unknown): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(o) + '\n');
};

// ---------------------------------------------------------------------------------------------------------------
// The head of an export: scalp, colliders, frames

interface HeadContext {
  ex: HeadExport;
  name: string;
  skin: H.HeadSkin;
  scalp: H.ScalpMesh;
  cols: H.HeadColliders;
  hairFrame: RigidFrame;
  toBone: (P: ArrayLike<number>) => Float64Array;
  torso: H.RadialSurface | null;
  solids: H.HairCollider[];
  /** the rig's shoulder capsules in the rest pose (hair head frame) */
  shoulders: H.Capsule[];
  /** the torso the dynamics and a hood lie on (torso.ts trunkSurface), with --body */
  trunk: H.RadialSurface | null;
  /** the upper arms (torso.ts armCapsules; head frame, rest pose), with --body */
  arms: Record<'L' | 'R', H.Capsule[]> | null;
}

function headContext(c: HairCliContext, ref: string): HeadContext {
  const file = c.headFile(ref);
  const ex = readHeadExport(file);
  const bone = boneFrame(ex, 'neutral', 'head');
  const hairFrame = H.headFrameFromBone(bone);
  const t = H.boneLocalTransform(hairFrame, bone.matrix);
  const skin = H.headSkinFromExport(ex);
  const scalp = H.scalpFromSkin(skin);
  const cols = H.headCollidersFromSkin(skin);
  const bodyFile = c.options.get('body');
  const body = bodyFile ? H.parseBodyExport(JSON.parse(fs.readFileSync(bodyFile, 'utf8'))) : null;
  const torso = body && H.torsoSurfaceFromBody(body, hairFrame);
  const solids: H.HairCollider[] = [...(cols.neck ? [cols.neck] : []), ...(torso ? [torso] : [])];
  const rig = ex.doc.bones as { present: string[]; rest: number[] };
  const shoulders = H.shoulderCapsules(H.bodyJointsToLocal(H.bodyJointsFromRest(rig.present, rig.rest), hairFrame));
  const trunk = body && H.trunkSurface(H.torsoSurfaceFromBody(body, hairFrame, undefined, H.TORSO_RULES.trunkElMinDeg), shoulders);
  const upperArms = body && H.armCapsules(body, H.armJointsFromRest(rig.present, rig.rest));
  const inHair = (caps: readonly H.Capsule[]): H.Capsule[] => caps.map((cap) => H.colliderToLocal(cap, hairFrame));
  const arms = upperArms && { L: inHair(upperArms.L), R: inHair(upperArms.R) };
  return { ex, name: path.basename(file, '.json'), skin, scalp, cols, hairFrame, toBone: (P) => H.mapPoints(P, t.toBone), torso, solids, shoulders, trunk, arms };
}

// ---------------------------------------------------------------------------------------------------------------
// hair-body

export async function hairBody(c: HairCliContext): Promise<void> {
  if (!c.positional.length) throw new Error('usage: hair-body <dressed dir|dressed.blend>… [--name <id>] [--out <dir>]');
  c.requireWritingMode();
  const out = c.options.get('out') ?? path.join(paths.output, '_detail', 'hair', 'body');
  fs.mkdirSync(out, { recursive: true });
  const bin = c.blenderBin();
  for (const p of c.positional) {
    const blend = c.blendOf(p);
    const id = c.positional.length === 1 && c.options.get('name') ? c.options.get('name')! : path.basename(path.dirname(blend));
    const file = path.join(out, `${id}-body.json`);
    const s = await c.runOnBlend(bin, blend, 'body_export.py', [file], Number(c.options.get('threads') ?? 3));
    const body = H.parseBodyExport(JSON.parse(fs.readFileSync(file, 'utf8')));
    const torso = H.torsoSurfaceFromBody(body);
    writeJson(path.join(out, `${id}-torso.json`), H.torsoSurfaceFile(torso));
    const cells = torso.radius.filter((r) => r > 0).length;
    console.log(`${id}: ${path.relative(paths.root, file)} (${s.toFixed(1)} s), objects ${Object.keys(body.objects).join(', ')}; torso ${cells}/${torso.radius.length} cells`);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// hair-export

/**
 * The hood, from the head surface (collision 1.2.0): over the neck and, with --body, the torso (it lies on them instead of
 * cutting into them), the clearance kept at the real head skin and hair roots, the hem resting on the shoulders, the neck
 * and the torso. The hood of 1.0.0 from the head ellipsoid (`--hood ellipsoid`) is retired: skin stood up to 38.5 mm out of
 * it (e2e-02), and hair between a wall and the head it cuts into never came to rest.
 */
function hoodOf(h: HeadContext): H.EquipmentContainer {
  const under = [...(h.cols.neck ? [h.cols.neck] : []), ...(h.trunk ? [h.trunk] : [])];
  const points = Float64Array.from([...headSkinPoints(h), ...h.scalp.positions]);
  return H.hoodContainerFromSurface(h.cols.surface, h.scalp.landmarks.browFrontY, { points, body: [...h.shoulders, ...under], over: under });
}

/** Head skin points (not the neck) for the clearance of a container to the head. */
function headSkinPoints(h: HeadContext): Float64Array {
  const out: number[] = [];
  h.skin.labels.forEach((l, i) => {
    if (!l.startsWith('neck')) out.push(h.skin.positions[3 * i], h.skin.positions[3 * i + 1], h.skin.positions[3 * i + 2]);
  });
  return Float64Array.from(out);
}

export function hairExport(c: HairCliContext): void {
  const [ref] = c.positional;
  if (!ref) throw new Error('usage: hair-export <head> [--body <body.json>] [--styles …] [--levels …] [--contain hood|helmet] [--out <dir>]');
  if (c.options.has('hood')) throw new Error('detail: --hood is retired: --contain hood builds the hood from the head surface, the ellipsoid hood cut into the head');
  c.requireWritingMode();
  const t0 = performance.now();
  const h = headContext(c, ref);
  const out = c.options.get('out') ?? path.join(paths.output, '_detail', 'hair', h.name);
  fs.mkdirSync(out, { recursive: true });
  const styles = listOpt(c, 'styles', HAIR_STYLES) as HairStyle[];
  const levels = listOpt(c, 'levels', LEVELS) as Level[];
  const contain = c.options.get('contain');
  if (contain && contain !== 'hood' && contain !== 'helmet') throw new Error(`detail: --contain ${contain}: hood or helmet`);
  let container: H.EquipmentContainer | null = null;
  const containInfo: Record<string, unknown> = {};
  if (contain === 'helmet') {
    if (!h.ex.components.includes('helmet')) throw new Error(`detail: ${h.name} has no helmet (export a character wearing one)`);
    const shell = H.helmetContainerFromShell(H.toFrame(positions(h.ex, 'neutral', 'helmet'), h.hairFrame), triangles(h.ex, 'helmet', 'neutral'));
    container = shell;
    containInfo.fitRmsMm = shell.fit.rms * 1000;
  } else if (contain === 'hood') {
    container = hoodOf(h);
    const mesh = H.containerMesh(container);
    for (const style of styles)
      writeJson(path.join(out, `${style}-hood-container-mesh.json`), {
        frame: 'head',
        positions: Array.from(h.toBone(mesh.positions), (v) => Math.round(v * 1e6) / 1e6),
        triangles: Array.from(mesh.triangles),
      });
    containInfo.meshTriangles = mesh.triangles.length / 3;
    containInfo.clearanceToHead = H.containerClearance(container, headSkinPoints(h));
    if (container.surface) containInfo.surfaceSource = container.surface.source;
  }
  const variant = contain;
  const fromHairline = H.boundaryDistance(h.scalp.positions, h.scalp.triangles);
  const zones = H.scalpTriangleZones(h.scalp, fromHairline);
  const views: Record<string, V3> = { front: H.viewDirection(0, 5), tq: H.viewDirection(35, 8), back: H.viewDirection(180, 8), top: H.viewDirection(0, 80) };
  const msSetup = ms(t0);
  for (const style of styles) {
    const tg = performance.now();
    const over: Record<string, number> = {};
    if (c.options.get('guides')) over.guides = Number(c.options.get('guides'));
    if (c.options.get('children')) over.childrenPerGuide = Number(c.options.get('children'));
    if (c.options.get('thickness')) over.thickness = Number(c.options.get('thickness'));
    const groom = H.growGroom(H.groomPreset(style, over), { scalp: h.scalp, head: h.cols.surface, colliders: h.solids });
    const binding = H.bindChildren(groom);
    let guides = groom.strands.positions;
    const stats: Record<string, unknown> = {
      head: h.name,
      style,
      variant: variant ?? null,
      versions: {
        groom: H.GROOM_VERSION,
        representations: H.REPRESENTATIONS_VERSION,
        collision: H.COLLISION_VERSION,
        measures: H.HAIR_MEASURES_VERSION,
        pipeline: H.HAIR_PIPELINE_VERSION,
        torso: H.TORSO_VERSION,
      },
      colour: groom.spec.colour,
      guides: groom.strands.count,
      points: groom.strands.points,
      children: binding.count,
      msSetup,
      msGroom: ms(tg),
      notes: groom.notes,
      torso: h.torso ? { cells: h.torso.radius.filter((r) => r > 0).length, of: h.torso.radius.length } : null,
      levels: {},
    };
    if (container) {
      const tc = performance.now();
      guides = H.containedRest(groom, container, h.cols.surface, h.solids);
      stats.contain = { ...containInfo, msContain: ms(tc), guidesBefore: H.measureClipping(groom.strands.positions, [container]), guidesAfter: H.measureClipping(guides, [container]) };
    }
    const inp: H.RepresentationInput = { groom, binding, guides, scalp: h.scalp, colliders: [h.cols.surface, ...h.solids, ...(container ? [container] : [])] };
    for (const level of levels) {
      const tl = performance.now();
      const geo = H.buildRepresentation(REP[level], inp);
      const rec: Record<string, unknown> = { representation: geo.representation, ms: ms(tl) };
      const base = H.exportBase(style, level, variant);
      if (geo.strands) {
        const s = geo.strands;
        const skipRoot = (i: number): boolean => i % s.points === 0;
        const data = H.strandFileData(s, h.toBone(s.positions));
        fs.writeFileSync(path.join(out, `${base}-strands.f32`), Buffer.from(data.buffer, data.byteOffset, data.byteLength));
        writeJson(path.join(out, `${base}-strands.json`), { frame: 'head', format: 'f32', count: s.count, points: s.points, data: `${base}-strands.f32` } satisfies H.StrandFileHeader);
        rec.strands = { count: s.count, points: s.points, coverage: H.strandCoverage(s, h.scalp) };
        rec.clipping = {
          solids: H.measureClipping(s.positions, [h.cols.surface, ...h.solids], 0.0005, skipRoot),
          container: container ? H.measureClipping(s.positions, [container], 0.0005, skipRoot) : null,
          resolvedPoints: s.resolvedPoints,
        };
        if (level === 'L0') {
          const tz = performance.now();
          rec.zones = Object.fromEntries(Object.entries(views).map(([v, d]) => [v, H.strandZoneCoverage(s, h.scalp, zones, d)]));
          rec.rootsPerCm2 = H.zoneRootDensity(s, h.scalp, fromHairline);
          rec.msZones = ms(tz);
        }
      }
      if (geo.mesh) {
        const m = geo.mesh;
        writeJson(path.join(out, `${base}-mesh.json`), H.meshFileJson(m, h.toBone(m.positions), m.representation === 'cards' ? 2 * (groom.strands.points - 1) : 0));
        rec.mesh = { representation: m.representation, vertices: m.positions.length / 3, triangles: m.triangles.length / 3 };
        if (level === 'L3') rec.envelope = H.envelopeMeasures(m, h.scalp);
      }
      if (geo.underlayer) {
        writeJson(path.join(out, `${base}-underlayer.json`), H.meshFileJson(geo.underlayer, h.toBone(geo.underlayer.positions)));
        rec.underlayer = { triangles: geo.underlayer.triangles.length / 3 };
      }
      (stats.levels as Record<string, unknown>)[level] = rec;
    }
    const file = path.join(out, `${style}${variant ? `-${variant}` : ''}-stats.json`);
    fs.writeFileSync(file, JSON.stringify(round(stats), null, 1) + '\n');
    const lv = stats.levels as Record<string, Record<string, unknown>>;
    const env = lv.L3?.envelope as H.EnvelopeMeasures | undefined;
    const zf = (lv.L0?.zones as Record<string, Record<H.ScalpZone, H.ZoneCoverage>> | undefined)?.front?.front;
    console.log(
      `${style}${variant ? `-${variant}` : ''}: ${levels.join(' ')} in ${ms(tg).toFixed(0)} ms` +
        (env
          ? `; L3 hairline step ${env.hairline.stepMaxDeg.toFixed(2)}° rough ${env.hairline.roughnessDeg.toFixed(2)}°, see-through ${(env.seeThrough.share * 100).toFixed(2)} % (parting ${env.seeThrough.partingCells}), lumps ${env.lumpinessMm.toFixed(2)} mm`
          : '') +
        (zf ? `; L0 front coverage (front view) ${zf.coverage.toFixed(3)}` : '') +
        ` → ${path.relative(paths.root, file)}`,
    );
  }
}

// ---------------------------------------------------------------------------------------------------------------
// hair-plan

/** Named shot sets of hair-plan (shot ids are `<style>[-variant]-<level>-<view>`, as hair-colour expects). */
export const HAIR_SHOT_SETS: Readonly<Record<string, readonly string[]>> = {
  /** the validation set of VISUAL_VALIDATION.md, Hair (round B2) */
  validation: [
    ...HAIR_STYLES.map((s) => `${s}:L0:tq`),
    ...['long', 'bob', 'ponytail', 'braid', 'afro'].map((s) => `${s}:L0:back`),
    'long:L0:side',
    ...['long', 'short', 'afro'].flatMap((s) => ['L0', 'L1', 'L2', 'L3', 'hybrid'].flatMap((l) => [`${s}:${l}:tq`, `${s}:${l}:far`])),
    'long:L0:tq:hood',
    'long:L0:back:hood',
    'long:L0:tq:hood:mesh',
    'none:none:tq',
    'none:none:far',
    'none:none:back',
    'none:none:side',
  ],
  /** every level of every style at three-quarter and far, and the bald references (gain calibration) */
  calibration: [...HAIR_STYLES.flatMap((s) => ['L0', 'L1', 'L2', 'L3', 'hybrid'].flatMap((l) => [`${s}:${l}:tq`, `${s}:${l}:far`])), 'none:none:tq', 'none:none:far'],
  /** the L3 envelope and afro L0 close-ups (round B2 before/after) */
  lod: ['long:L3:tq', 'long:L3:far', 'long:L3:front', 'afro:L3:tq', 'afro:L3:far', 'afro:L0:tq', 'afro:L0:front', 'bob:L3:tq', 'none:none:tq', 'none:none:far', 'none:none:front'],
  /** helmet renders (an export of a character wearing the helmet, --contain helmet) */
  helmet: ['long:L0:tq:helmet', 'long:L0:back:helmet', 'afro:L0:tq:helmet', 'none:none:tq', 'none:none:back'],
};

function specOfShortcut(s: string): H.HairShotSpec {
  const [style, level, view, ...rest] = s.split(':');
  const variant = rest.find((r) => r !== 'mesh');
  const id = style === 'none' ? `none-${view}` : `${style}${variant ? `-${variant}` : ''}${rest.includes('mesh') ? '-mesh' : ''}-${level}-${view}`;
  return H.parseShotSpec([id, style, level, view, ...rest].join(':'));
}

export function hairPlan(c: HairCliContext): void {
  const [dir, planFile] = c.positional;
  if (!dir || !planFile) throw new Error('usage: hair-plan <export dir> <plan.json> (--set validation|calibration|lod|helmet | --shots "<id:style:level:view[:variant][:mesh]> …")');
  c.requireWritingMode();
  const set = c.options.get('set');
  let shots: H.HairShotSpec[];
  if (set) {
    if (!HAIR_SHOT_SETS[set]) throw new Error(`detail: --set ${set}: one of ${Object.keys(HAIR_SHOT_SETS).join(', ')}`);
    shots = HAIR_SHOT_SETS[set].map(specOfShortcut);
  } else {
    const list = (c.options.get('shots') ?? '').split(/\s+/).filter(Boolean);
    if (!list.length) throw new Error('detail: hair-plan needs --set or --shots');
    shots = list.map((s) => (s.split(':').length >= 4 && !HAIR_STYLES.includes(s.split(':')[0] as HairStyle) && s.split(':')[0] !== 'none' ? H.parseShotSpec(s) : specOfShortcut(s)));
  }
  const colours: Record<string, V3> = {};
  for (const s of shots) {
    if (s.style === 'none' || colours[s.style]) continue;
    const f = path.join(dir, `${s.style}${s.variant ? `-${s.variant}` : ''}-stats.json`);
    const alt = path.join(dir, `${s.style}-stats.json`);
    const file = fs.existsSync(f) ? f : alt;
    if (!fs.existsSync(file)) throw new Error(`detail: no stats for ${s.style} in ${dir} (run hair-export)`);
    colours[s.style] = (JSON.parse(fs.readFileSync(file, 'utf8')) as { colour: V3 }).colour;
  }
  const gains = c.options.get('gains');
  const calibration = gains ? (JSON.parse(fs.readFileSync(gains, 'utf8')) as H.RenderCalibration) : undefined;
  const size = Number(c.options.get('size') ?? 480);
  const plan = H.hairRenderPlan(shots, {
    dir: path.resolve(dir),
    colours,
    hide: (c.options.get('hide') ?? 'App_short02').split(',').filter(Boolean),
    samples: Number(c.options.get('samples') ?? 24),
    width: size,
    height: size,
    ...(calibration ? { calibration } : {}),
  });
  writeJson(planFile, plan);
  console.log(`${planFile}: ${shots.length} shots (${calibration ? `gains ${gains}` : `HAIR_RENDER_CALIBRATION ${H.HAIR_RENDER_CALIBRATION.version}`})`);
}

// ---------------------------------------------------------------------------------------------------------------
// hair-colour

export async function hairColour(c: HairCliContext): Promise<void> {
  const [dir] = c.positional;
  if (!dir) throw new Error('usage: hair-colour <render dir> [--write <file>] [--next <table.json> --version <x.y.z> [--base <table.json>]]');
  if (c.options.get('write') || c.options.get('next')) c.requireWritingMode();
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.png'));
  const rx = /^(.+)-(L1|L2|L3|hybrid)-(\w+)\.png$/;
  const rows: H.LodColourRecord[] = [];
  for (const f of files.sort()) {
    const m = rx.exec(f);
    if (!m) continue;
    const [, base, level, view] = m;
    const l0 = path.join(dir, `${base}-L0-${view}.png`),
      bald = path.join(dir, `none-${view}.png`);
    if (!fs.existsSync(l0) || !fs.existsSync(bald)) continue;
    const [ib, i0, il] = [await readRgb(bald, { alpha: 'drop' }), await readRgb(l0, { alpha: 'drop' }), await readRgb(path.join(dir, f), { alpha: 'drop' })];
    const r = H.lodColour(ib, i0, il);
    // 1.1.0: the lightness distribution (lodColour compares means only) and the silhouette against L0
    const dist = H.lodLightness(ib, i0, il);
    const sil = H.silhouetteIoU(ib, i0, il);
    rows.push(round({ ...H.lodColourRecord(base, level, view, r), distribution: dist, silhouette: sil }) as H.LodColourRecord);
    console.log(
      `${base.padEnd(14)} ${level.padEnd(6)} ${view.padEnd(5)} ΔE ${r.deltaE.toFixed(2).padStart(5)}  L* ${r.lightness[0].toFixed(1)} → ${r.lightness[1].toFixed(1)}  ratio ${r.ratio.map((x) => x.toFixed(3)).join(' ')}  (${r.pixels} px)` +
        `  W1 ${dist.quantileDistance.toFixed(2)}  spread ${dist.spread.map((x) => x.toFixed(1)).join(' → ')}  local ${dist.localContrast.map((x) => x.toFixed(2)).join(' → ')}  IoU ${sil.iou.toFixed(3)}`,
    );
  }
  const write = c.options.get('write');
  if (write) writeJson(write, { version: H.HAIR_PIPELINE_VERSION, threshold: H.HAIR_COLOUR_THRESHOLD, rows });
  const next = c.options.get('next');
  if (next) {
    const version = c.options.get('version');
    if (!version) throw new Error('detail: hair-colour --next needs --version');
    const baseFile = c.options.get('base');
    const base = baseFile ? (JSON.parse(fs.readFileSync(baseFile, 'utf8')) as H.RenderCalibration) : H.HAIR_RENDER_CALIBRATION;
    // --previous: the hair-colour rows of the render before (planned with --base-previous, by default HAIR_RENDER_CALIBRATION)
    const prevRows = c.options.get('previous');
    const prevTable = c.options.get('base-previous');
    const previous = prevRows
      ? {
          rows: (JSON.parse(fs.readFileSync(prevRows, 'utf8')) as { rows: H.LodColourRecord[] }).rows,
          table: prevTable ? (JSON.parse(fs.readFileSync(prevTable, 'utf8')) as H.RenderCalibration) : H.HAIR_RENDER_CALIBRATION,
        }
      : undefined;
    // --tolerance: levels within this ΔE of L0 at both views keep their gains (calibrationStep's default 1.5 otherwise)
    const tolerance = c.options.get('tolerance');
    if (tolerance !== undefined && !(Number(tolerance) >= 0)) throw new Error(`detail: hair-colour --tolerance ${tolerance}: a ΔE ≥ 0`);
    const table = H.calibrationStep(base, rows, {
      version,
      source: `hair-colour ${path.relative(paths.root, path.resolve(dir))}`,
      ...(previous ? { previous } : {}),
      ...(tolerance !== undefined ? { toleranceDeltaE: Number(tolerance) } : {}),
    });
    writeJson(next, table);
    console.log(`${next}: gains ${table.version} from ${baseFile ?? `HAIR_RENDER_CALIBRATION ${base.version}`}`);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// hair-sequence

const SCENARIOS = ['head-turn', 'head-turn-rigid', 'jolt', 'walk', 'helmet-off', 'hood'] as const;
type Scenario = (typeof SCENARIOS)[number];

function rotateAbout(f: RigidFrame, axis: V3, deg: number, shift: V3 = [0, 0, 0]): RigidFrame {
  const a = (deg * Math.PI) / 180,
    c = Math.cos(a),
    s = Math.sin(a);
  const [x, y, z] = axis;
  const r = (v: V3): V3 => {
    const d = x * v[0] + y * v[1] + z * v[2];
    const cr: V3 = [y * v[2] - z * v[1], z * v[0] - x * v[2], x * v[1] - y * v[0]];
    return [v[0] * c + cr[0] * s + x * d * (1 - c), v[1] * c + cr[1] * s + y * d * (1 - c), v[2] * c + cr[2] * s + z * d * (1 - c)];
  };
  return { origin: [f.origin[0] + shift[0], f.origin[1] + shift[1], f.origin[2] + shift[2]], x: r(f.x), y: r(f.y), z: r(f.z) };
}

const smooth = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** What a sequence moves: the rig, and what hangs on its body in the rest pose (hair head frame). */
export interface SequenceFigure {
  rig: { present: string[]; parents: Array<string | null>; rest: number[] };
  hairFrame: RigidFrame;
  shoulders: H.Capsule[];
  arms: Record<'L' | 'R', H.Capsule[]>;
  trunk: H.RadialSurface;
  neck: H.HeadColliders['neck'];
  /** height of the ground (m; the walk alone asks for it) */
  ground: () => number;
}

/** The head of a scenario and the body beside it, frame by frame in the world: the walk carries every part on its own bone. */
export function sequenceMotion(fig: SequenceFigure, scenario: Scenario): { head: RigidFrame[]; body: H.BodyCollider[][] } {
  const { rig, hairFrame: rest } = fig;
  const head: RigidFrame[] = [];
  // the torso and the foot of the neck lie in the chest's frame; where the body is rigid, that is the hair head frame of
  // the rest pose
  const onChest = { trunk: fig.trunk, neck: fig.neck };
  const limbs = [...fig.shoulders, ...fig.arms.L, ...fig.arms.R];
  const carried = (frames: readonly RigidFrame[]): H.BodyCollider[][] =>
    frames.map((f) =>
      H.sequenceBody(
        limbs.map((cap) => H.colliderToWorld(cap, f)),
        onChest,
        f,
      ),
    );
  if (scenario === 'walk') {
    const ground = fig.ground();
    const skel = buildSkeleton({ bones: rig.present, parents: rig.parents.map((p) => (p === null ? -1 : rig.present.indexOf(p))), rest: rig.rest }, MAKEHUMAN_MAPPING);
    const sp = stanceParams(skel, ground);
    const st = neutralStance(skel, sp, { x: 0, y: 0, heading: 0 });
    const plan = planFootsteps(sp, st.feet, { x: 0, y: -2.4, heading: 0 }, GAITS.walk);
    const frames = synthesizeLocomotion(skel, sp, plan, footSoles(skel, ground), { fps: 30, base: st.pose });
    const hb = jointBone(skel, 'head');
    const idx = (n: string): number => skel.bones.indexOf(n);
    const frameOf = (x: { t: readonly number[]; q: Parameters<typeof qRotate>[0] }): RigidFrame => ({
      origin: [...x.t] as V3,
      x: qRotate(x.q, [1, 0, 0]),
      y: qRotate(x.q, [0, 1, 0]),
      z: qRotate(x.q, [0, 0, 1]),
    });
    // the chest: the bone the collar bones and the neck hang from
    const chest = idx('spine01');
    const atRest = worldTransforms(skel, restPose(skel));
    const toBone = <T extends H.CarriedCollider>(cap: T, bone: number): T => H.colliderToLocal(H.colliderToWorld(cap, rest), frameOf(atRest[bone]));
    const parts = { trunk: toBone(onChest.trunk, chest), neck: onChest.neck && toBone(onChest.neck, chest) };
    const arms = (['L', 'R'] as const).map((s) => ({ bone: idx(`upperarm01.${s}`), caps: fig.arms[s].map((cap) => toBone(cap, idx(`upperarm01.${s}`))) }));
    const body: H.BodyCollider[][] = [];
    for (const fr of frames) {
      const w = worldTransforms(skel, fr.pose);
      head.push(H.headFrameFromBone(frameOf(w[hb])));
      const t = (n: string): V3 => [...w[idx(n)].t] as V3;
      const shoulders = H.shoulderCapsules({
        neckBase: t('neck01'),
        head: t('head'),
        clavicle: { L: t('clavicle.L'), R: t('clavicle.R') },
        shoulder: { L: t('shoulder01.L'), R: t('shoulder01.R') },
        upperarm: { L: t('upperarm01.L'), R: t('upperarm01.R') },
      });
      const upperArms = arms.flatMap(({ bone, caps }) => caps.map((cap) => H.colliderToWorld(cap, frameOf(w[bone]))));
      body.push(H.sequenceBody([...shoulders, ...upperArms], parts, frameOf(w[chest])));
    }
    return { head, body };
  }
  const turn = scenario === 'head-turn' || scenario === 'head-turn-rigid';
  const n = turn ? 50 : scenario === 'hood' ? 60 : 40;
  for (let f = 0; f < n; f++) {
    // the turn: 70° about the head bone's axis through its joint (the hair frame's origin and z)
    if (turn) head.push(rotateAbout(rest, rest.z, 70 * smooth((f - 10) / 15)));
    else if (scenario === 'jolt') head.push(f < 10 ? rest : rotateAbout(rest, rest.x, f === 10 ? -15 : -30, f === 10 ? [0, -0.025, 0] : [0, -0.05, 0]));
    else head.push(rest);
  }
  // head-turn: the head turns on the neck and the body stays where it is (the hair slides over it);
  // head-turn-rigid and the others: the body carried rigidly with the head (a whole-body turn)
  return { head, body: carried(scenario === 'head-turn' ? head.map(() => rest) : head) };
}

export function hairSequence(c: HairCliContext): void {
  const [ref] = c.positional;
  const style = c.options.get('style') as HairStyle | undefined;
  const scenario = c.options.get('scenario') as Scenario | undefined;
  if (!ref || !style || !scenario || !HAIR_STYLES.includes(style) || !SCENARIOS.includes(scenario))
    throw new Error(`usage: hair-sequence <head> --style ${HAIR_STYLES.join('|')} --scenario ${SCENARIOS.join('|')} --body <body.json> [--frames 0,10,20]`);
  c.requireWritingMode();
  const bodyFile = c.options.get('body');
  if (!bodyFile) throw new Error('detail: hair-sequence needs --body <body.json> (npm run detail -- hair-body <dressed character>): hair that moves lies on the torso');
  const h = headContext(c, ref);
  const out = c.options.get('out') ?? path.join(paths.output, '_detail', 'hair', 'sequence');
  fs.mkdirSync(out, { recursive: true });
  const rest = h.hairFrame;
  const { head, body } = sequenceMotion(
    {
      rig: h.ex.doc.bones as SequenceFigure['rig'],
      hairFrame: rest,
      shoulders: h.shoulders,
      arms: h.arms!,
      trunk: h.trunk!,
      neck: h.cols.neck,
      ground: () => H.parseBodyExport(JSON.parse(fs.readFileSync(bodyFile, 'utf8'))).ground,
    },
    scenario,
  );
  let equipment: H.HairSequence['equipment'];
  if (scenario === 'helmet-off') {
    if (!h.ex.components.includes('helmet')) throw new Error(`detail: ${h.name} has no helmet (helmet-off needs an export of a character wearing one)`);
    const helmet = H.helmetContainerFromShell(H.toFrame(positions(h.ex, 'neutral', 'helmet'), rest), triangles(h.ex, 'helmet', 'neutral'));
    equipment = { initial: [{ id: 'helmet', kind: 'helmet' }], events: [{ frame: 10, item: null, id: 'helmet' }], containers: { helmet } };
  } else if (scenario === 'hood') {
    equipment = {
      events: [
        { frame: 10, item: { id: 'hood', kind: 'hood', up: true }, id: 'hood' },
        { frame: 40, item: { id: 'hood', kind: 'hood', up: false }, id: 'hood' },
      ],
      containers: { hood: hoodOf(h) },
    };
  }
  const over: Record<string, number> = {};
  if (c.options.get('guides')) over.guides = Number(c.options.get('guides'));
  // the groom rests on what the dynamics collides with at frame 0 (head solids and the frame-0 body): otherwise its
  // settled start moves the hair before frame 0
  const headSolids: H.HairCollider[] = h.cols.neck ? [h.cols.neck] : [];
  const colliders = H.sequenceGroomColliders(headSolids, body[0], head[0]);
  const groom = H.growGroom(H.groomPreset(style, over), { scalp: h.scalp, head: h.cols.surface, colliders });
  const binding = H.bindChildren(groom);
  const t0 = performance.now();
  const d = new H.HairDynamics({
    sequenceId: `${h.name}-${style}-${scenario}`,
    fps: 30,
    groom,
    head,
    headSurface: h.cols.surface,
    headSolids,
    body,
    ...(equipment ? { equipment } : {}),
  });
  const frames = (c.options.get('frames') ?? '0,10,20,30').split(',').map(Number);
  for (const f of frames) if (!Number.isInteger(f) || f < 0 || f >= head.length) throw new Error(`detail: frame ${f} outside 0…${head.length - 1}`);
  const np = groom.strands.points;
  const rows: Array<Record<string, unknown>> = [];
  for (const f of frames) {
    const r = d.frame(f);
    // the children follow the guides (childCollidersAt: an eased container, its open exits); clipping is measured
    // against the colliders themselves
    const cols = d.collidersAt(f);
    const s = H.sequenceStrands(d, f, { groom, binding, scalp: h.scalp });
    const base = `${style}-${scenario}-f${String(f).padStart(3, '0')}`;
    const data = H.strandFileData(s, h.toBone(s.positions));
    fs.writeFileSync(path.join(out, `${base}-strands.f32`), Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    writeJson(path.join(out, `${base}-strands.json`), { frame: 'head', format: 'f32', count: s.count, points: s.points, data: `${base}-strands.f32` });
    const dev = H.strandDeviation(r.local, d.definition.restLocal, np);
    rows.push({
      frame: f,
      file: `${base}-strands.json`,
      head: r.positions.length ? head[f] : null,
      equipment: r.equipment,
      deviationMm: { max: dev.max * 1000, tipMax: dev.tipMax * 1000 },
      clipping: H.measureClipping(s.positions, cols, 0.0005, (i) => i % s.points === 0),
    });
  }
  // guide points an item holds: moved more than 0.5 mm from the groom by its contained rest (0: the item does not touch
  // this groom, and its removal shows nothing)
  const held: Record<string, number> = {};
  for (const [key, cr] of d.definition.containedRest) {
    let n = 0;
    const rl = d.definition.restLocal;
    for (let i = 0; i < cr.length; i += 3) if (Math.hypot(cr[i] - rl[i], cr[i + 1] - rl[i + 1], cr[i + 2] - rl[i + 2]) > 0.0005) n++;
    held[key] = n;
  }
  const manifest = {
    label: APPROXIMATION_LABEL,
    head: h.name,
    style,
    scenario,
    fps: 30,
    frames: head.length,
    groom: groom.key,
    guidePoints: groom.strands.count * np,
    heldPoints: held,
    msDynamics: ms(t0),
    rows,
    note: 'strands in the head bone frame of the rest pose: the hair relative to the head (draw on the rest head)',
  };
  const file = path.join(out, `${style}-${scenario}.json`);
  fs.writeFileSync(file, JSON.stringify(round(manifest), null, 1) + '\n');
  console.log(`${style} ${scenario}: ${head.length} frames, wrote ${frames.length} (${ms(t0).toFixed(0)} ms) → ${path.relative(paths.root, file)}`);
  for (const [key, n] of Object.entries(held)) console.log(`  ${key} holds ${n} of ${groom.strands.count * np} guide points`);
  for (const r of rows) console.log(`  f${r.frame}: deviation ${JSON.stringify(round(r.deviationMm, 2))} mm, equipment ${(r.equipment as H.EquipmentFrame).active ?? 'none'}`);
}
