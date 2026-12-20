/**
 * Storyboard-level dev test of a dressed generated character (internal Stage 2 Part IV, global stage 3;
 * docs/character-system/STORYBOARD_TEST.md).
 *
 * A testbed `storyboard.json` names an e2e run (its dressed character, from the run's report), a set (floor and wall
 * presets of the look library) and a list of vertical frames: a pose, staging props, a framing and a camera. Blender
 * (storyboard_frames.py) poses the character, stages each frame, renders it in Cycles and exports the posed scene as a
 * GLB; Three.js draws each GLB from the same camera under the same light (appearance-view.ts, materials converted by
 * preset). Per frame: the colour difference of the two pictures and a side-by-side; for the run: a contact sheet of
 * both renderers and two SHA-256 of every Cycles frame, of the file and of its decoded pixels, so a repeated run can be
 * compared exactly (`repeatOf`). The pixel hash is the reproducibility test: a PNG can differ in bytes (metadata) with
 * the same picture.
 *
 * Not a production render: no film spec, no shot QC, no narration. ARCHIVE 001–003 are never involved.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { characterSystem as cs, type AppearanceLightSpec as LightSpec, type AppearanceViewSpec as ViewSpec } from '../engines/character/index.js';
import { loadBlenderEnv, runBlender } from '../engines/cycles/index.js';
import { paths } from '../core/paths.js';
import type { Logger } from '../core/logger.js';
import { readRgba, writeRgbPng } from '../lib/media/image.js';
import { COMPARE_LIGHT, compareImages, runViewer, sideBySide, type ViewCompare } from './appearance-compare.js';
import { contactSheet } from './visual-benchmark.js';

const SCRIPT = 'src/engines/character/generation/blender/storyboard_frames.py';
const VIEWER = 'src/engines/character/runtime/appearance-view.ts';
export const STORYBOARD_POSES = ['stand', 'walk', 'sit', 'reach', 'overhead', 'present'] as const;

/**
 * Lights a frame can name (Part V). `studio` is the dressed-appearance comparison light and the default, so frames
 * without a light render as before. `side` is a hard directional key from the subject's right, low, over a dark world;
 * `lowkey` is a high back-side key over a near-black world. One sun and a uniform world each, so Three.js draws the
 * same light (view-stage.ts).
 */
export const STORYBOARD_LIGHTS = {
  studio: COMPARE_LIGHT,
  side: { sun: [-0.96, -0.1, 0.26], irradiance: 4, world: [0.05, 0.05, 0.055] },
  lowkey: { sun: [0.5, 0.45, 0.74], irradiance: 3.5, world: [0.02, 0.02, 0.025] },
} as const satisfies Record<string, LightSpec>;
export type StoryboardLight = keyof typeof STORYBOARD_LIGHTS;
const LIGHT_IDS = Object.keys(STORYBOARD_LIGHTS) as [StoryboardLight, ...StoryboardLight[]];

export const Storyboard = z
  .object({
    schema: z.literal('0.1.0'),
    id: z.string().regex(/^[a-z0-9-]+$/),
    purpose: z.string(),
    character: z.object({ run: z.string() }).strict(),
    set: z.object({ floor: z.string(), wall: z.string() }).strict(),
    render: z.object({ width: z.number().int().min(64).max(2160), height: z.number().int().min(64).max(3840), samples: z.number().int().min(1).max(4096) }).strict(),
    frames: z
      .array(
        z
          .object({
            id: z.string().regex(/^F\d{2}$/),
            beat: z.string(),
            pose: z.enum(STORYBOARD_POSES),
            props: z.array(z.enum(['seat', 'desk'])).optional(),
            /** An object held by the right hand, through the existing tablet grip contract (acting.hold_tablet: carry,
             * grip.read_tablet: read). Opt-in, standing frames only. */
            hold: z.enum(['tablet-carry', 'tablet-read']).optional(),
            /** `clothing`: the left sleeve and shoulder seam; `equipment`: the first worn equipment part (a belt radio
             * preferred, never the helmet), Part V */
            framing: z.enum(['full', 'medium', 'close', 'clothing', 'equipment']),
            light: z.enum(LIGHT_IDS).optional(),
            azimuth: z.number().min(-180).max(180),
            elevation: z.number().min(-45).max(60).optional(),
            lens: z.number().min(14).max(200),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();
export type Storyboard = z.infer<typeof Storyboard>;

/** Problems a storyboard can have that the schema cannot see (pure). */
export function storyboardIssues(sb: Storyboard): string[] {
  const out: string[] = [];
  const ids = sb.frames.map((f) => f.id);
  if (new Set(ids).size !== ids.length) out.push('a frame id is used twice');
  for (const ref of [sb.set.floor, sb.set.wall]) if (!cs.surfaces.isPreset(ref)) out.push(`unknown material preset ${ref}`);
  for (const f of sb.frames) {
    if (f.props?.includes('seat') && f.pose !== 'sit') out.push(`${f.id}: a seat only under the sit pose`);
    if (f.props?.includes('desk') && f.pose !== 'sit' && f.pose !== 'reach') out.push(`${f.id}: a desk or panel only with the sit or reach pose`);
    // the grip contract is solved from a standing arm; P0 is the measurement pose and is never changed by a prop
    if (f.hold && f.pose !== 'stand') out.push(`${f.id}: a held object only with the stand pose`);
  }
  if (/archive-00[123]/.test(sb.id) || /archive-00[123]/.test(sb.character.run)) out.push('ARCHIVE 001–003 are never used by a dev test');
  return out;
}

export function loadStoryboard(file: string): Storyboard {
  const sb = Storyboard.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
  const issues = storyboardIssues(sb);
  if (issues.length) throw new Error(`storyboard ${file}: ${issues.join('; ')}`);
  return sb;
}

export interface StoryboardReport {
  schema: '0.1.0';
  id: string;
  character: { run: string; appearance: string; fingerprint: string; identity?: string };
  blender: string;
  three: string;
  light: LightSpec;
  frames: Array<{
    id: string;
    beat: string;
    pose: string;
    framing: string;
    hold?: string;
    light: StoryboardLight;
    lens: number;
    props: Record<string, unknown>;
    cyclesSha256: string;
    cyclesPixelSha256?: string;
    renderSeconds: number;
    compare: ViewCompare;
  }>;
  seconds: { cycles: number; three: number };
  sheet: string;
  repeat?: StoryboardRepeat;
}

/**
 * A repeated run against an earlier one, per Cycles frame: `identicalPixels` (the decoded pictures are the same; the
 * reproducibility claim), of which `identicalBytes` (the files too), and `differing` with the pixel difference.
 */
export interface StoryboardRepeat {
  of: string;
  identicalPixels: string[];
  identicalBytes: string[];
  differing: Array<{ id: string; maxAbs: number; meanAbs: number }>;
  missing: string[];
}

type FrameHashes = { id: string; cyclesSha256: string; cyclesPixelSha256?: string };

/**
 * Sort the frames of a repeat by their hashes (pure). Frames whose pixel hash matches need no pixel comparison; the
 * others (`compare`) do. An earlier report without pixel hashes (before Part IV's fix) can only match by bytes.
 */
export function classifyRepeat(prev: FrameHashes[], cur: FrameHashes[]): { identicalPixels: string[]; identicalBytes: string[]; compare: string[]; missing: string[] } {
  const out = { identicalPixels: [] as string[], identicalBytes: [] as string[], compare: [] as string[], missing: [] as string[] };
  for (const f of cur) {
    const p = prev.find((x) => x.id === f.id);
    if (!p) out.missing.push(f.id);
    else if (p.cyclesSha256 === f.cyclesSha256) {
      out.identicalBytes.push(f.id);
      out.identicalPixels.push(f.id);
    } else if (p.cyclesPixelSha256 && p.cyclesPixelSha256 === f.cyclesPixelSha256) out.identicalPixels.push(f.id);
    else out.compare.push(f.id);
  }
  return out;
}

const sha = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const pixelSha = (img: { width: number; height: number; data: Uint8Array | Uint8ClampedArray | Buffer }) =>
  crypto.createHash('sha256').update(`${img.width}x${img.height}:`).update(img.data).digest('hex');

export async function runStoryboardTest(file: string, opts: { outDir?: string; repeatOf?: string; e2eReport?: string; log?: Logger } = {}): Promise<StoryboardReport> {
  const sb = loadStoryboard(file);
  const out = path.resolve(opts.outDir ?? path.join(paths.output, sb.id));
  fs.mkdirSync(path.join(out, 'three'), { recursive: true });
  // the character: the dressed result of the e2e run named by the storyboard
  const run = JSON.parse(fs.readFileSync(path.join(paths.root, sb.character.run), 'utf8')) as { id: string };
  // the run's report in its default place, or one named by --e2e (a run written with --out)
  const e2eReport = opts.e2eReport ? path.resolve(opts.e2eReport) : path.join(paths.output, '_characters', 'e2e', run.id, 'e2e-report.json');
  if (!fs.existsSync(e2eReport)) throw new Error(`no e2e report for ${run.id}: run \`npx tsx src/cli/character.ts e2e ${sb.character.run}\` first`);
  const rep = JSON.parse(fs.readFileSync(e2eReport, 'utf8')) as { appearance?: { dir: string; fingerprint: string }; character?: { fingerprints?: { identity?: string } } };
  if (!rep.appearance) throw new Error(`the e2e run ${run.id} has no dressed character`);
  const appDir = path.resolve(paths.root, rep.appearance.dir);
  const areq = JSON.parse(fs.readFileSync(path.join(appDir, 'request.json'), 'utf8')) as cs.appearance.AppearanceRequest;
  const H = (areq.body.request as { height: number }).height;
  const setSurface = (ref: string) => cs.surfaces.surfaceAssignment('equipment', { textured: false, preset: ref });
  const set = { floor: setSurface(sb.set.floor), wall: setSurface(sb.set.wall) };
  const light = COMPARE_LIGHT;
  const frameLight = (f: { light?: StoryboardLight }): LightSpec => STORYBOARD_LIGHTS[f.light ?? 'studio'];
  const req = {
    model: path.join(appDir, 'dressed.blend'),
    set,
    light,
    width: sb.render.width,
    height: sb.render.height,
    samples: sb.render.samples,
    height_m: H,
    frames: sb.frames.map((f) => ({ ...f, lightSpec: frameLight(f) })),
  };
  fs.writeFileSync(path.join(out, 'request.json'), JSON.stringify(req, null, 1));

  const env = loadBlenderEnv();
  const bin = path.join(env.installs[env.roles.generation]!.dir, 'blender');
  let t = Date.now();
  const r = await runBlender(bin, path.join(paths.root, SCRIPT), [path.join(out, 'request.json'), out], {
    timeoutMs: 60 * 60_000,
    onLine: (l) => (l.startsWith('FAE_STORYBOARD') ? opts.log?.info(l.slice(0, 160)) : undefined),
  });
  if (r.code !== 0 || !r.lines.some((l) => l.includes('FAE_STORYBOARD_OK'))) throw new Error(`storyboard_frames.py failed (exit ${r.code}): ${r.lines.slice(-8).join(' | ')}`);
  const cyclesSeconds = (Date.now() - t) / 1000;
  const meta = JSON.parse(fs.readFileSync(path.join(out, 'frames.json'), 'utf8')) as {
    blender: string;
    frames: Array<{ id: string; eye: [number, number, number]; target: [number, number, number]; lens: number; width: number; height: number; props: Record<string, unknown>; renderSeconds: number }>;
  };

  // Three.js: every preset of the character and the set, by reference
  const surfaces: Record<string, cs.surfaces.ThreeSurface> = {};
  for (const s of [...areq.items.map((i) => i.surface), ...Object.values(areq.surfaces ?? {}), ...(areq.equipment ?? []).flatMap((e) => [e.surface, e.visor]), set.floor, set.wall])
    if (s) surfaces[s.preset] = s.three;
  t = Date.now();
  const frames: StoryboardReport['frames'] = [];
  const pairs: string[] = [];
  for (const f of meta.frames) {
    const view: ViewSpec = { name: f.id, eye: f.eye, target: f.target, orthoScale: 1, lens: f.lens, width: f.width, height: f.height, background: 'world' };
    const b64 = fs.readFileSync(path.join(out, 'glb', `${f.id}.glb`)).toString('base64');
    const spec = sb.frames.find((x) => x.id === f.id)!;
    const th = await runViewer<{ views: Array<{ name: string; png: string }> }>(VIEWER, 'faeAppearanceView', [b64, [view], frameLight(spec), surfaces]);
    const tf = path.join(out, 'three', `${f.id}.png`);
    fs.writeFileSync(tf, Buffer.from(th.views[0]!.png.split(',')[1]!, 'base64'));
    const cf = path.join(out, 'cycles', `${f.id}.png`);
    const a = await readRgba(cf);
    const b = await readRgba(tf);
    await writeRgbPng(sideBySide(a, b), path.join(out, `pair-${f.id}.png`));
    pairs.push(`pair-${f.id}`);
    frames.push({
      id: f.id,
      beat: spec.beat,
      pose: spec.pose,
      framing: spec.framing,
      ...(spec.hold ? { hold: spec.hold } : {}),
      light: spec.light ?? 'studio',
      lens: f.lens,
      props: f.props,
      cyclesSha256: sha(cf),
      cyclesPixelSha256: pixelSha(a),
      renderSeconds: f.renderSeconds,
      compare: compareImages(f.id, a, b),
    });
    opts.log?.info(`three ${f.id}`);
  }
  const threeSeconds = (Date.now() - t) / 1000;
  // contact sheet: Cycles on the top row, Three.js under it
  const sheetDir = path.join(out, 'sheet');
  fs.mkdirSync(sheetDir, { recursive: true });
  for (const f of meta.frames) {
    fs.copyFileSync(path.join(out, 'cycles', `${f.id}.png`), path.join(sheetDir, `${f.id} Cycles.png`));
    fs.copyFileSync(path.join(out, 'three', `${f.id}.png`), path.join(sheetDir, `${f.id} Three.js.png`));
  }
  const names = [...meta.frames.map((f) => `${f.id} Cycles`), ...meta.frames.map((f) => `${f.id} Three.js`)];
  const sheet = path.join(out, 'storyboard.jpg');
  await contactSheet(sheetDir, names, sheet, `${sb.id}  ${run.id}  appearance ${rep.appearance.fingerprint}  Blender ${meta.blender}`, meta.frames.length, { w: 216, h: 384 });

  const three = JSON.parse(fs.readFileSync(path.join(paths.root, 'node_modules', 'three', 'package.json'), 'utf8')).version as string;
  const report: StoryboardReport = {
    schema: '0.1.0',
    id: sb.id,
    character: { run: run.id, appearance: rep.appearance.dir, fingerprint: rep.appearance.fingerprint, identity: rep.character?.fingerprints?.identity },
    blender: meta.blender,
    three,
    light,
    frames,
    seconds: { cycles: Math.round(cyclesSeconds * 10) / 10, three: Math.round(threeSeconds * 10) / 10 },
    sheet: path.relative(paths.root, sheet),
  };
  if (opts.repeatOf) {
    const prev = JSON.parse(fs.readFileSync(path.join(path.resolve(opts.repeatOf), 'storyboard.json'), 'utf8')) as StoryboardReport;
    const c = classifyRepeat(prev.frames, frames);
    const differing: StoryboardRepeat['differing'] = [];
    for (const id of c.compare) {
      const a = await readRgba(path.join(path.resolve(opts.repeatOf), 'cycles', `${id}.png`));
      const b = await readRgba(path.join(out, 'cycles', `${id}.png`));
      let max = 0;
      let sum = 0;
      for (let k = 0; k < a.data.length; k++) {
        const d = Math.abs(a.data[k]! - b.data[k]!);
        max = Math.max(max, d);
        sum += d;
      }
      // a frame decoded the same can still hash differently if an earlier report has no pixel hash
      if (max === 0) c.identicalPixels.push(id);
      else differing.push({ id, maxAbs: max, meanAbs: Math.round((sum / a.data.length) * 1000) / 1000 });
    }
    report.repeat = { of: path.relative(paths.root, path.resolve(opts.repeatOf)), identicalPixels: c.identicalPixels, identicalBytes: c.identicalBytes, differing, missing: c.missing };
  }
  fs.writeFileSync(path.join(out, 'storyboard.json'), JSON.stringify(report, null, 1));
  return report;
}
