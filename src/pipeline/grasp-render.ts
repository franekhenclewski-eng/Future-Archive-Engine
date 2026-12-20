/**
 * Grasp visualization in both renderers (internal Stage 2 Part IV, global stage 3;
 * docs/character-system/GRASP_VISUALIZATION.md).
 *
 * For each object category and intent: solve the grasp with the reference hands (the same solver call the tests and
 * the e2e use), turn the solution into primitives (system/grasp-scene.ts), draw them in Cycles (grasp_views.py) and
 * Three.js (grasp-view.ts) under the comparison light, and measure silhouette IoU and colour difference per view
 * (appearance-compare.ts). Writes a side-by-side sheet per scene and grasp.json. The tablet `read` hold is the
 * regression baseline of internal Stage 1 (global stages 1 and 2; docs/TABLET_GRIP.md).
 */
import fs from 'node:fs';
import path from 'node:path';
import { characterSystem as cs, type AppearanceLightSpec as LightSpec, type AppearanceViewSpec as ViewSpec } from '../engines/character/index.js';
import { loadBlenderEnv, runBlender } from '../engines/cycles/index.js';
import { paths } from '../core/paths.js';
import type { Logger } from '../core/logger.js';
import { readRgba, writeRgbPng } from '../lib/media/image.js';
import { COMPARE_LIGHT, compareImages, runViewer, sideBySide, type ViewCompare } from './appearance-compare.js';

const SCRIPT = 'src/engines/character/generation/blender/grasp_views.py';
const VIEWER = 'src/engines/character/runtime/grasp-view.ts';

/** The categories drawn: every registered object's intents (the tablet's three first: the baseline). */
export function graspCases(): Array<{ object: string; intent: string }> {
  const out: Array<{ object: string; intent: string }> = [];
  for (const o of cs.interaction.INTERACTION_OBJECTS) for (const i of o.intents) out.push({ object: o.id, intent: i.id });
  return out.sort((a, b) => (a.object === 'tablet' ? 0 : 1) - (b.object === 'tablet' ? 0 : 1));
}

type V3 = [number, number, number];
/** Object frame (+Y up) → Blender (+Z up): (x, y, z) → (x, −z, y), a rotation. */
const toBlender = (v: readonly number[]): V3 => [v[0]!, -v[2]!, v[1]!];

export function blenderPrims(prims: cs.graspScene.GraspPrim[]): cs.graspScene.GraspPrim[] {
  return prims.map((p) =>
    p.kind === 'sphere'
      ? { ...p, centre: toBlender(p.centre) }
      : p.kind === 'cyl'
        ? { ...p, a: toBlender(p.a), b: toBlender(p.b) }
        : { ...p, centre: toBlender(p.centre), axes: p.axes.map(toBlender) as [V3, V3, V3] },
  );
}

/** Two views around the scene's bounds (object frame directions, converted): front-right-above and back-left. */
export function graspViews(bounds: { centre: V3; radius: number }, px = 384): ViewSpec[] {
  const c = toBlender(bounds.centre);
  const R = Math.max(bounds.radius, 0.03);
  const view = (name: string, d: V3): ViewSpec => {
    const n = Math.hypot(...d);
    const b = toBlender(d.map((x) => x / n));
    return { name, eye: [c[0] + b[0] * 2, c[1] + b[1] * 2, c[2] + b[2] * 2], target: c, orthoScale: R * 2.3, width: px, height: px };
  };
  return [view('a', [0.55, 0.45, 1]), view('b', [-0.8, 0.35, -0.55])];
}

export interface GraspRenderReport {
  schema: '0.1.0';
  sceneVersion: string;
  engine: string;
  hands: { length: number };
  light: LightSpec;
  scenes: Array<{ name: string; object: string; intent: string; verdict: string; plan: string; contacts: cs.graspScene.GraspScene['contacts']; views: ViewCompare[] }>;
  seconds: { cycles: number; three: number };
}

export async function runGraspRender(
  opts: {
    outDir?: string;
    handLength?: number;
    /** a character's own hands (the e2e) instead of the reference hands of `handLength` */
    hands?: { L: cs.grasp.HandModel; R: cs.grasp.HandModel };
    /** the holds to draw (default: every registered object and intent, or those of `only`) */
    cases?: Array<{ object: string; intent: string }>;
    /** passed to the solver with the hands (shoulder width and reach of the character) */
    body?: { shoulderHalfWidth: number; reach: number };
    samples?: number;
    only?: string[];
    log?: Logger;
  } = {},
): Promise<GraspRenderReport> {
  const out = path.resolve(opts.outDir ?? path.join(paths.root, 'output', '_grasp'));
  const L = opts.handLength ?? 0.19;
  const hands = opts.hands ?? { L: cs.grasp.referenceHand('L', L), R: cs.grasp.referenceHand('R', L) };
  const cases = opts.cases ?? graspCases().filter((c) => !opts.only?.length || opts.only.includes(c.object));
  const scenes = cases.map(({ object, intent }) => {
    const obj = cs.interaction.interactionObject(object);
    const sol = cs.grasp.solveGrasp(obj, intent, { hands, ...(opts.body ? { body: opts.body } : {}) });
    const scene = cs.graspScene.graspScene(obj, sol);
    return { name: `${object}-${intent}`, object, intent, sol, scene, prims: blenderPrims(scene.prims), views: graspViews(scene.bounds as { centre: V3; radius: number }) };
  });
  fs.mkdirSync(path.join(out, 'cycles'), { recursive: true });
  fs.mkdirSync(path.join(out, 'three'), { recursive: true });
  const specFile = path.join(out, 'scenes.json');
  fs.writeFileSync(specFile, JSON.stringify({ light: COMPARE_LIGHT, samples: opts.samples ?? 64, scenes: scenes.map((s) => ({ name: s.name, prims: s.prims, views: s.views })) }));

  const env = loadBlenderEnv();
  const bin = path.join(env.installs[env.roles.generation]!.dir, 'blender');
  let t = Date.now();
  const r = await runBlender(bin, path.join(paths.root, SCRIPT), [specFile, path.join(out, 'cycles')], { timeoutMs: 60 * 60_000 });
  if (r.code !== 0 || !r.lines.some((l) => l.includes('FAE_GRASP_VIEWS_OK'))) throw new Error(`grasp_views.py failed (exit ${r.code}): ${r.lines.slice(-6).join(' | ')}`);
  const cyclesSeconds = (Date.now() - t) / 1000;
  opts.log?.info('cycles grasp views done', { seconds: cyclesSeconds });

  t = Date.now();
  const report: GraspRenderReport = {
    schema: '0.1.0',
    sceneVersion: cs.graspScene.GRASP_SCENE_VERSION,
    engine: cs.grasp.GRASP_ENGINE_VERSION,
    hands: { length: opts.hands ? Math.round(opts.hands.L.length * 1000) / 1000 : L },
    light: COMPARE_LIGHT,
    scenes: [],
    seconds: { cycles: 0, three: 0 },
  };
  for (const s of scenes) {
    const th = await runViewer<{ views: Array<{ name: string; png: string }> }>(VIEWER, 'faeGraspView', [s.prims, s.views, COMPARE_LIGHT]);
    fs.mkdirSync(path.join(out, 'three', s.name), { recursive: true });
    const views: ViewCompare[] = [];
    for (const v of th.views) {
      const tf = path.join(out, 'three', s.name, `${v.name}.png`);
      fs.writeFileSync(tf, Buffer.from(v.png.split(',')[1]!, 'base64'));
      const a = await readRgba(path.join(out, 'cycles', s.name, `${v.name}.png`));
      const b = await readRgba(tf);
      views.push(compareImages(`${s.name}/${v.name}`, a, b));
      await writeRgbPng(sideBySide(a, b), path.join(out, `pair-${s.name}-${v.name}.png`));
    }
    report.scenes.push({
      name: s.name,
      object: s.object,
      intent: s.intent,
      verdict: s.sol.verdict,
      plan: s.sol.plan.hands.map((h) => `${h.side}:${h.affordance}:${h.strategy}`).join(' + '),
      contacts: s.scene.contacts,
      views,
    });
  }
  report.seconds = { cycles: Math.round(cyclesSeconds * 10) / 10, three: Math.round(((Date.now() - t) / 1000) * 10) / 10 };
  fs.writeFileSync(path.join(out, 'grasp.json'), JSON.stringify(report, null, 1));
  return report;
}
