/**
 * Node host for the 3D runtime: drives headless Chromium (software WebGL2 via
 * SwiftShader — no GPU required) and streams PNG frames into FFmpeg.
 *
 * Every frame is rendered from (spec, seed, frameIndex) only, so a shot can be
 * re-rendered in isolation and produce identical output.
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import type { ProductionSpec, ShotSpec } from '../../../core/schema.js';
import type { TimelineShot } from '../../../core/timeline.js';
import type { Logger } from '../../../core/logger.js';
import { paths } from '../../../core/paths.js';
import { resolveLook } from '../../../core/look/index.js';
import { characters, type CharacterDef } from '../../character/index.js';
import type { LightingExperiment, QualityProfile, RuntimeShot } from '../runtime/context.js';
import { ffmpegPipe } from '../../../lib/media/ffmpeg.js';
import { INTERMEDIATE_ARGS } from '../../../lib/media/encoding.js';

const ORIGIN = 'http://fae.runtime';
const MIME: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.png': 'image/png',
  '.glb': 'model/gltf-binary',
};
/** URL prefix under which the runtime fetches identity models (payload.models) */
export const ASSET_PREFIX = 'assets/identities/';
const IDENTITY_ASSETS = () => path.join(paths.output, '_assets', 'identities');

/**
 * The local file served for a runtime URL path: the runtime bundle, or an identity model under ASSET_PREFIX (built
 * by the Blender builder, never part of the bundle). null for a path that escapes its root.
 */
export function resolveServedFile(urlPath: string, roots = { runtime: paths.runtimeDist, identities: IDENTITY_ASSETS() }): string | null {
  const rel = urlPath === '/' ? 'index.html' : decodeURIComponent(urlPath.slice(1));
  const asset = rel.startsWith(ASSET_PREFIX);
  const base = path.resolve(asset ? roots.identities : roots.runtime);
  const file = path.resolve(base, asset ? rel.slice(ASSET_PREFIX.length) : rel);
  return file.startsWith(base + path.sep) ? file : null;
}

export const CHROMIUM_ARGS = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-gpu-sandbox'];

export class RuntimeSession {
  private constructor(
    readonly browser: Browser,
    readonly page: Page,
    readonly log?: Logger,
  ) {}

  static async open(quality: QualityProfile, log?: Logger): Promise<RuntimeSession> {
    const browser = await chromium.launch({ args: CHROMIUM_ARGS });
    // the browser is the caller's to close only once open() returns the session: a step after the launch that fails
    // closes it here, as an open browser keeps the process alive (`fae` reports an error through process.exitCode)
    try {
      const page = await browser.newPage({ viewport: { width: quality.width, height: quality.height } });
      const session = new RuntimeSession(browser, page, log);
      const seenWarnings = new Set<string>();
      page.on('console', (m) => {
        const text = m.text();
        if (/GPU stall due to ReadPixels|PCFSoftShadowMap/.test(text)) return;
        if (m.type() === 'error') log?.error('runtime console error', { text });
        else if (m.type() === 'warning') {
          // a warning repeated per material or per export (GLTFExporter) is logged once per session
          const t = text.slice(0, 400);
          if (seenWarnings.has(t)) return;
          seenWarnings.add(t);
          log?.warn('runtime console warning', { text: t, note: 'repeats of this text are not logged again in this session' });
        }
      });
      page.on('pageerror', (e) => log?.error('runtime page error', { message: e.message }));
      await page.route(`${ORIGIN}/**`, async (route) => {
        const u = new URL(route.request().url());
        const file = resolveServedFile(u.pathname);
        if (!file || !fs.existsSync(file)) return route.fulfill({ status: 404, body: 'not found' });
        return route.fulfill({ body: fs.readFileSync(file), contentType: MIME[path.extname(file)] ?? 'application/octet-stream' });
      });
      await page.goto(`${ORIGIN}/index.html`);
      await page.waitForFunction(() => (window as unknown as { FAE?: { ready: boolean } }).FAE?.ready === true, null, { timeout: 60_000 });
      return session;
    } catch (e) {
      await browser.close().catch(() => undefined);
      throw e;
    }
  }

  async load(payload: RuntimeShot) {
    return this.page.evaluate((p) => window.FAE.load(p), payload);
  }

  async inspect(frame: number) {
    return this.page.evaluate((f) => window.FAE.inspect(f), frame);
  }

  /** Scene-contract sample of one frame (camera, lights, exposure, fog), for another render backend. */
  async sample(frame: number) {
    return this.page.evaluate((f) => window.FAE.sample(f), frame);
  }

  /** GLB of the static set at `frame` (no characters, lights, cameras). */
  async exportSet(frame: number): Promise<{ glb: Buffer; meshes: number; substituted: string[]; skipped: string[] }> {
    const r = await this.page.evaluate((f) => window.FAE.exportSet(f), frame);
    return { glb: Buffer.from(r.glb, 'base64'), meshes: r.meshes, substituted: r.substituted, skipped: r.skipped };
  }

  /** Bone matrices of every shared identity model at `frame` (cast → PoseSnapshot; see SkinnedIdentity.snapshot). */
  async poses(frame: number) {
    return this.page.evaluate((f) => window.FAE.poses(f), frame);
  }
  /** Ankle and toe world positions per character at each frame (foot-contact measurement). */
  async feet(frames: number[]) {
    return this.page.evaluate((f) => window.FAE.feet(f), frames);
  }
  async grip(frames: number[]) {
    return this.page.evaluate((f) => window.FAE.grip(f), frames);
  }

  async renderPng(frame: number): Promise<Buffer> {
    const dataUrl = await this.page.evaluate((f) => window.FAE.render(f), frame);
    return Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
  }

  async close() {
    await this.browser.close().catch(() => undefined);
  }
}

/**
 * @param models cast id → identity asset name (directory under output/_assets/identities) for cast members drawn
 *   from their shared cinematic model; omitted = every character is procedural (the default)
 */
/** @param experiment parity lighting experiments only (RuntimeShot.experiment) */
export function buildPayload(
  spec: ProductionSpec,
  shot: ShotSpec,
  quality: QualityProfile,
  models?: Record<string, string>,
  post?: 'full' | 'raw' | 'shadow-plate' | 'matte' | 'ungraded',
  experiment?: LightingExperiment,
): RuntimeShot {
  const look = resolveLook(spec.look, shot.look, shot.environment.template);
  const cast: Record<string, CharacterDef> = {};
  for (const m of spec.cast) {
    const def = characters[m.character];
    if (!def) throw new Error(`Unknown character "${m.character}" for cast "${m.id}"`);
    cast[m.id] = def;
  }
  const shotIndex = spec.shots.findIndex((s) => s.id === shot.id);
  const urls = models && Object.keys(models).length ? Object.fromEntries(Object.entries(models).map(([c, name]) => [c, `${ORIGIN}/${ASSET_PREFIX}${name}/model.glb`])) : undefined;
  return {
    shot,
    cast,
    fps: spec.format.fps,
    seed: spec.seed * 1000 + shotIndex + 1,
    quality,
    ...(urls ? { models: urls } : {}),
    ...(post && post !== 'full' ? { post } : {}),
    ...(spec.animation?.contact === 2 || spec.animation?.contact === 3 ? { contact: spec.animation.contact } : {}),
    ...(experiment ? { experiment } : {}),
    ...(look ? { look } : {}),
  };
}

export interface RenderShotResult {
  file: string;
  frames: number;
  seconds: number;
  msPerFrame: number;
  diagnostics: Awaited<ReturnType<RuntimeSession['load']>>;
  /** Character framing at 25 %, 50 % and 75 % of the editorial frames (for QC). */
  framing: Array<{ frame: number; views: Awaited<ReturnType<RuntimeSession['inspect']>> }>;
}

/** Render one shot (editorial frames + transition handle) to an intermediate MP4. */
export async function renderShot(opts: {
  session: RuntimeSession;
  spec: ProductionSpec;
  shot: ShotSpec;
  timing: TimelineShot;
  quality: QualityProfile;
  outFile: string;
  log: Logger;
  onFrame?: (frame: number, total: number) => void;
  /** cast id → identity asset name (cinematic identities drawn from their shared model) */
  models?: Record<string, string>;
}): Promise<RenderShotResult> {
  const { session, spec, shot, timing, quality, outFile, log } = opts;
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const t0 = Date.now();
  const diagnostics = await session.load(buildPayload(spec, shot, quality, opts.models));
  if (diagnostics.unknownTracks.length) log.warn('tracks reference unknown controls', { shot: shot.id, unknown: diagnostics.unknownTracks });
  log.info('shot scene built', { shot: shot.id, meshes: diagnostics.drawCalls, triangles: diagnostics.triangles, loadMs: Date.now() - t0 });
  const tmp = outFile + '.partial.mp4';
  const enc = ffmpegPipe(['-f', 'image2pipe', '-framerate', String(spec.format.fps), '-c:v', 'png', '-i', '-', ...INTERMEDIATE_ARGS, '-r', String(spec.format.fps), '-an', tmp]);
  const total = timing.renderFrames;
  const tr = Date.now();
  try {
    for (let f = 0; f < total; f++) {
      const png = await session.renderPng(f);
      await enc.write(png); // rejects with the encoder's own error when the encoder has exited
      opts.onFrame?.(f, total);
    }
    enc.stdin.end();
    await enc.done;
  } catch (e) {
    enc.stdin.destroy();
    await enc.done.catch(() => undefined);
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  // inspect only after every frame is encoded, so inspection can never alter the pictures
  const framing = [];
  if (shot.characters.length)
    for (const q of [0.25, 0.5, 0.75]) {
      const frame = Math.min(timing.frames - 1, Math.round(timing.frames * q));
      framing.push({ frame, views: await session.inspect(frame) });
    }
  fs.renameSync(tmp, outFile);
  const seconds = (Date.now() - t0) / 1000;
  return { file: outFile, frames: total, seconds, msPerFrame: (Date.now() - tr) / total, diagnostics, framing };
}
