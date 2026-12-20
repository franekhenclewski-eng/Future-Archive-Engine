/**
 * Exchange round-trip test runner (internal Stage 2 Part III, global stage 3;
 * docs/character-system/COMPATIBILITY_MATRIX.md).
 *
 * For a generated body: in every installed Blender version of config/blender.json, export GLB, FBX, OBJ, USD and
 * Alembic and import them back (exchange_test.py); import each version's files into the other version; then load the
 * GLB in Chromium with Three.js the way the runtime does and compare its skinned pose with Blender's. Writes
 * `exchange.json` with everything measured and the verdict per format and tool (`exchangeVerdicts`, pure).
 *
 * Opt-in tool, not part of production. Runs one Blender process at a time.
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { build } from 'vite';
import { characterSystem as cs } from '../engines/character/index.js';
import { loadBlenderEnv, runBlender } from '../engines/cycles/index.js';
import { paths } from '../core/paths.js';
import type { Logger } from '../core/logger.js';
import { makehumanRoot } from './appearance.js';

const SCRIPT = 'src/engines/character/generation/blender/exchange_test.py';
const PROBE = 'src/engines/character/runtime/exchange-probe.ts';
const SKIN = 'skins/young_caucasian_male/young_lightskinned_male_diffuse.png';

type Stats = { p99: number; max: number } | null;

export interface ThreeProbe {
  glbFrom: string;
  three: string;
  skinned: boolean;
  bones: number;
  vertices: number;
  morphTargets: number;
  clips: number;
  texture: boolean;
  maxInfluences: number;
  restErrorMm: Stats;
  /** against Blender's own pose (dual-quaternion skinning, all influences, shape key) */
  posedErrorMm: Stats;
  /** against Blender's pose with linear skinning: what remains is the 4-influence limit and implementation */
  posedErrorMmLinear: Stats;
  /**
   * The opt-in dual-quaternion mode (decision D3, off in productions) against Blender's own pose: what remains is the
   * 4-influence limit. Null when the bones are not rigid.
   */
  posedErrorMmDualQuaternion?: Stats;
}

function stats(v: number[]): Stats {
  if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b);
  const r = (x: number) => Math.round(x * 1000) / 1000;
  return { p99: r(s[Math.min(s.length - 1, Math.floor(0.99 * (s.length - 1)))]!), max: r(s[s.length - 1]!) };
}

/** Nearest source vertex for every probe vertex (a uniform grid; the GLB splits vertices at UV seams). */
export function nearestMap(src: number[][], pts: number[]): { map: number[]; dist: number[] } {
  const cell = 0.01;
  const key = (x: number, y: number, z: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  const grid = new Map<string, number[]>();
  src.forEach((p, i) => {
    const k = key(p[0]!, p[1]!, p[2]!);
    grid.set(k, [...(grid.get(k) ?? []), i]);
  });
  const map: number[] = [];
  const dist: number[] = [];
  for (let i = 0; i < pts.length; i += 3) {
    const [x, y, z] = [pts[i]!, pts[i + 1]!, pts[i + 2]!];
    let best = -1;
    let bd = Infinity;
    let sure = false;
    for (let r = 1; r < 64; r *= 2) {
      for (let dx = -r; dx <= r; dx++)
        for (let dy = -r; dy <= r; dy++)
          for (let dz = -r; dz <= r; dz++)
            for (const j of grid.get(`${Math.floor(x / cell) + dx},${Math.floor(y / cell) + dy},${Math.floor(z / cell) + dz}`) ?? []) {
              const p = src[j]!;
              const d = Math.hypot(p[0]! - x, p[1]! - y, p[2]! - z);
              if (d < bd) ((bd = d), (best = j));
            }
      // the cube of r cells round the probe's cell holds every source within r × cell of the probe: a candidate
      // farther than that may have a nearer one in the next ring (stopping at the first candidate missed it)
      if (best >= 0 && bd <= r * cell) {
        sure = true;
        break;
      }
    }
    // nothing within the widest cube, or only a candidate farther than its reach: a nearer source may lie outside it
    if (!sure)
      src.forEach((p, j) => {
        const d = Math.hypot(p[0]! - x, p[1]! - y, p[2]! - z);
        if (d < bd) ((bd = d), (best = j));
      });
    map.push(best);
    dist.push(bd);
  }
  return { map, dist };
}

export async function threeProbe(glb: string, sourceJson: string, version: string): Promise<ThreeProbe> {
  const src = JSON.parse(fs.readFileSync(sourceJson, 'utf8')) as { rest: number[][]; pose: number[][]; poseLinear: number[][]; restFrame: number; poseFrame: number; fps: number };
  const bundle = (await build({
    configFile: false,
    logLevel: 'silent',
    build: { write: false, lib: { entry: path.join(paths.root, PROBE), formats: ['iife'], name: 'FaeExchangeProbe' }, minify: false },
  })) as Array<{ output: Array<{ type: string; code?: string }> }>;
  const code = bundle[0]!.output.find((o) => o.type === 'chunk')!.code!;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><html><body></body></html>');
    await page.addScriptTag({ content: code });
    // glTF time 0 is the first exported frame (1)
    const times = [(src.restFrame - 1) / src.fps, (src.poseFrame - 1) / src.fps];
    const b64 = fs.readFileSync(glb).toString('base64');
    const r = (await page.evaluate(([b, t]) => (globalThis as unknown as { faeExchangeProbe: (b: string, t: number[]) => Promise<unknown> }).faeExchangeProbe(b, t), [b64, times] as const)) as {
      skinned: boolean;
      bones: number;
      vertices: number;
      morphTargets: number;
      clips: unknown[];
      texture: boolean;
      maxInfluences: number;
      positions: number[][];
      positionsDualQuaternion: number[][];
    };
    const [rest, pose] = r.positions as [number[], number[]];
    const { map, dist } = nearestMap(src.rest, rest);
    const err = (ref: number[][], p: number[] = pose) => map.map((j, k) => Math.hypot(p[3 * k]! - ref[j]![0]!, p[3 * k + 1]! - ref[j]![1]!, p[3 * k + 2]! - ref[j]![2]!) * 1000);
    const poseDq = r.positionsDualQuaternion[1] ?? [];
    const threeVersion = JSON.parse(fs.readFileSync(path.join(paths.root, 'node_modules', 'three', 'package.json'), 'utf8')).version as string;
    return {
      glbFrom: version,
      three: threeVersion,
      skinned: r.skinned,
      bones: r.bones,
      vertices: r.vertices,
      morphTargets: r.morphTargets,
      clips: r.clips.length,
      texture: r.texture,
      maxInfluences: r.maxInfluences,
      restErrorMm: stats(dist.map((d) => d * 1000)),
      posedErrorMm: stats(err(src.pose)),
      posedErrorMmLinear: stats(err(src.poseLinear)),
      posedErrorMmDualQuaternion: poseDq.length ? stats(err(src.pose, poseDq)) : null,
    };
  } finally {
    await browser.close();
  }
}

export interface ExchangeReport {
  schema: '0.1.0';
  body: string;
  blender: Record<string, unknown>;
  cross: Record<string, unknown>;
  three?: ThreeProbe;
  verdicts: ReturnType<typeof cs.exchange.exchangeVerdicts>;
}

export async function runExchange(bodyDir: string, opts: { outDir?: string; log?: Logger } = {}): Promise<ExchangeReport> {
  const out = path.resolve(opts.outDir ?? path.join(bodyDir, 'exchange'));
  fs.mkdirSync(out, { recursive: true });
  const env = loadBlenderEnv();
  const versions = Object.entries(env.installs)
    .filter(([, i]) => fs.existsSync(path.join(i.dir, 'blender')))
    .map(([v, i]) => ({ v, bin: path.join(i.dir, 'blender') }));
  const skin = path.join(makehumanRoot(), 'proxies', SKIN);
  // FAE's generator saves a .blend; other providers (MPFB) only a GLB, which is then the source as imported
  const body = fs.existsSync(path.resolve(bodyDir, 'body.blend')) ? path.resolve(bodyDir, 'body.blend') : path.resolve(bodyDir, 'body.glb');
  const blender: Record<string, unknown> = {};
  const cross: Record<string, unknown> = {};
  const run = async (bin: string, args: string[]) => {
    // Eevee renders headless through EGL (Mesa llvmpipe on a machine without a GPU; docs/TECH_STACK.md)
    const r = await runBlender(bin, path.join(paths.root, SCRIPT), args, {
      timeoutMs: 20 * 60_000,
      env: { EGL_PLATFORM: 'surfaceless' },
      onLine: (l) => (l.startsWith('FAE_EXCHANGE') ? opts.log?.info(l.slice(0, 200)) : undefined),
    });
    if (r.code !== 0) throw new Error(`exchange test failed (exit ${r.code}): ${r.lines.slice(-6).join(' | ')}`);
  };
  for (const { v, bin } of versions) {
    // renders only in the generation version: the other version's files are compared numerically
    await run(bin, [out, skin, '', `body=${body}`, ...(v === env.roles.generation ? ['render=1'] : [])]);
    blender[v] = JSON.parse(fs.readFileSync(path.join(out, `exchange-${v}.json`), 'utf8'));
  }
  for (const a of versions)
    for (const b of versions)
      if (a.v !== b.v) {
        await run(b.bin, [out, skin, '', `from=${a.v}`]);
        cross[`${a.v}->${b.v}`] = JSON.parse(fs.readFileSync(path.join(out, `cross-${a.v}-to-${b.v}.json`), 'utf8'));
      }
  const gen = env.roles.generation;
  const three = fs.existsSync(path.join(out, `body-${gen}.glb`)) ? await threeProbe(path.join(out, `body-${gen}.glb`), path.join(out, `source-${gen}.json`), gen) : undefined;
  const report: ExchangeReport = {
    schema: '0.1.0',
    body: path.relative(paths.root, bodyDir),
    blender,
    cross,
    ...(three ? { three } : {}),
    verdicts: cs.exchange.exchangeVerdicts(blender as never, cross as never, three),
  };
  fs.writeFileSync(path.join(out, 'exchange.json'), JSON.stringify(report, null, 2));
  return report;
}
