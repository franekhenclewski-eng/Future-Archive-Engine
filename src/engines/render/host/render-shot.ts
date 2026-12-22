/**
 * Node host for the 3D runtime: drives headless Chromium (software WebGL2 via
 * SwiftShader — no GPU required) and streams PNG frames into FFmpeg, or keeps them
 * as files for an encode from frames (renderShotFrames).
 *
 * Every frame is rendered from (spec, seed, frameIndex) only, so a shot can be
 * re-rendered in isolation and produce identical output.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import type { ProductionSpec, ShotSpec } from '../../../core/schema.js';
import type { TimelineShot } from '../../../core/timeline.js';
import type { Logger } from '../../../core/logger.js';
import { locomotionModeFor } from '../../../core/locomotion-pin.js';
import { outDir, paths } from '../../../core/paths.js';
import { resolveLook } from '../../../core/look/index.js';
import { hash16 } from '../../../core/generation/artifact.js';
import { characters, planShot, type CharacterDef, type FootContactSummary, type MeasuredLeg, type ReferenceMeasurements } from '../../character/index.js';
import { footContactSummary, measureShotFeet } from './foot-contact.js';
import type { LightingExperiment, QualityProfile, RuntimeLocomotion, RuntimeShot } from '../runtime/context.js';
import { ffmpegPipe } from '../../../lib/media/ffmpeg.js';
import { INTERMEDIATE_ARGS } from '../../../lib/media/encoding.js';
import {
  closeFrames,
  discardedFrames,
  FRAME_ATTEMPTS,
  FrameFailedError,
  frameIndex,
  frameName,
  prepareFrames,
  readManifest,
  recordFailedFrame,
  recordFrame,
  samePicture,
  writeFrame,
  type ForgottenFrame,
  type FrameManifestV2,
  type FrameSetSpec,
} from '../../../lib/media/frames.js';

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

/**
 * What draws a session's pixels besides the runtime bundle: the Chromium build and the WebGL renderer (for SwiftShader,
 * its version and device). Part of the key of kept Three.js frames, so a Playwright or SwiftShader update never mixes
 * frames of two builds in one shot.
 */
export interface RendererFingerprint {
  chromium: string;
  gl: string;
}

export class RuntimeSession {
  private fingerprintOf?: Promise<RendererFingerprint>;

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
      await session.openPage();
      return session;
    } catch (e) {
      await browser.close().catch(() => undefined);
      throw e;
    }
  }

  /** Navigate to the runtime page and wait for it: a new document, so no module state of an earlier one is left. */
  private async openPage(): Promise<void> {
    await this.page.goto(`${ORIGIN}/index.html`);
    await this.page.waitForFunction(() => (window as unknown as { FAE?: { ready: boolean } }).FAE?.ready === true, null, { timeout: 60_000 });
  }

  async load(payload: RuntimeShot) {
    return this.page.evaluate((p) => window.FAE.load(p), payload);
  }

  /** Load the page again, then the shot (the fresh evaluation of the foot-contact measurement). */
  async reload(payload: RuntimeShot) {
    await this.openPage();
    return this.load(payload);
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
  /** Foot-contact samples per character at each frame (runtime/feet.ts). */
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

  /**
   * The Chromium version and the WebGL renderer of this session (UNMASKED_RENDERER_WEBGL), read once. Asked in a page of
   * its own, so the runtime page and its WebGL context are never touched.
   */
  fingerprint(): Promise<RendererFingerprint> {
    this.fingerprintOf ??= (async () => {
      const page = await this.browser.newPage();
      try {
        const gl = await page.evaluate(() => {
          const canvas = document.createElement('canvas');
          const g = (canvas.getContext('webgl2') ?? canvas.getContext('webgl')) as WebGLRenderingContext | null;
          if (!g) return 'no webgl';
          const info = g.getExtension('WEBGL_debug_renderer_info');
          const renderer = String(info ? g.getParameter(info.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER));
          g.getExtension('WEBGL_lose_context')?.loseContext();
          return renderer;
        });
        return { chromium: this.browser.version(), gl };
      } finally {
        await page.close().catch(() => undefined);
      }
    })();
    this.fingerprintOf.catch(() => (this.fingerprintOf = undefined));
    return this.fingerprintOf;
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
    locomotion: shotLocomotion(spec, shotIndex, models),
    ...(experiment ? { experiment } : {}),
    ...(look ? { look } : {}),
  };
}

/**
 * The legs of an identity model as its asset build measured them in the bind pose, whose thigh and shin the runtime
 * draws, its foot, measured with the sole level, and the front of its bent knee (`measurements.json` next to the GLB the
 * runtime loads; identity_asset.py, identity-knee.ts). The plan rolls that foot over the floor, so an asset without one
 * is refused: with a foot scaled from the procedural boot the planned toe joints lay 100 mm in front of the drawn ones
 * and the toes hovered 50 mm up in every push-off.
 */
export function modelLegs(name: string): MeasuredLeg {
  const file = path.join(IDENTITY_ASSETS(), name, 'measurements.json');
  const m = fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as { measurements?: Partial<ReferenceMeasurements> }).measurements : undefined;
  const { restLeg, foot, knee } = m ?? {};
  if (!restLeg || !foot)
    throw new Error(`identity asset ${name}: its measurements.json has no measured leg and foot for the locomotion plan; delete the asset folder, the next render builds it again`);
  const { ankleSole: ankle, heelPivot, mtp, ball, tip, halfWidth, toeLimit, envelope } = foot;
  return { ...restLeg, ankleHeight: ankle, foot: { ankle, heelPivot, mtp, ball, tip, halfWidth, toeLimit, envelope }, ...(knee ? { knee } : {}) };
}

/**
 * The locomotion of a shot for the runtime (design §2.1): the plans of planShot (2.0.0), or legacy 1.0.0 for a pinned
 * production. A character drawn from its identity model plans its `identity` drawer with the legs and the foot of that
 * model, by cast id: two members of the cast may be one character with two bodies.
 */
export function shotLocomotion(spec: ProductionSpec, shotIndex: number, models: Record<string, string> = {}): RuntimeLocomotion {
  const drawn = locomotionModeFor(spec.id) === 'plan' ? spec.shots[shotIndex].characters.filter((c) => models[c.cast]) : [];
  const measurements = Object.fromEntries(drawn.map((c) => [c.cast, modelLegs(models[c.cast])]));
  const p = planShot(spec, shotIndex, { measurements });
  return { version: p.version, mode: p.mode, plans: p.plans };
}

/**
 * Hash of the payload a production render gives the runtime (16 hex). Part of the key of kept Three.js frames: it covers
 * the host-side code that shapes the pictures (the seed formula, look resolution, the character definitions, model URLs)
 * that the shot key does not see.
 */
export function payloadHashOf(spec: ProductionSpec, shot: ShotSpec, quality: QualityProfile, models?: Record<string, string>): string {
  return hash16(buildPayload(spec, shot, quality, models));
}

export interface RenderShotResult {
  file: string;
  frames: number;
  seconds: number;
  msPerFrame: number;
  diagnostics: Awaited<ReturnType<RuntimeSession['load']>>;
  /** Character framing at 25 %, 50 % and 75 % of the editorial frames (for QC). */
  framing: Array<{ frame: number; views: Awaited<ReturnType<RuntimeSession['inspect']>> }>;
  /** foot contact of the drawn characters (design §2.8; QC `foot-contact`); absent for a shot without characters */
  footContact?: FootContactSummary;
}

/** The render a foot-contact report belongs to. */
export interface FeetReportOwner {
  /** quality tier: the reports of two tiers are two files (default: the frame size) */
  quality?: string;
  /** the shot's render key (pipeline/cache.ts) */
  key?: string;
  runId?: string;
}

/**
 * Measure the foot contact of a rendered shot (host/foot-contact.ts) and write the full report to
 * output/<id>/qc/foot-contact/<quality>/<shot>.json; the summary names that file (relative to the production's output
 * folder). Runs after every frame exists, on a page that is loaded again, so it can never alter the pictures.
 *
 * A measurement that fails twice never costs the shot its rendered file: the shot has no record then (undefined, logged
 * as a warning), which QC reports as not measured, and the next run measures the finished shot again
 * (pipeline/shot-render.ts). An abort rejects.
 */
export async function measureFeet(opts: {
  session: RuntimeSession;
  spec: ProductionSpec;
  shot: ShotSpec;
  quality: QualityProfile;
  /** the shot's payload when it is loaded in the session; else it is built and loaded here */
  payload?: RuntimeShot;
  models?: Record<string, string>;
  /** frames the shot renders */
  frames: number;
  owner?: FeetReportOwner;
  log: Logger;
  signal?: AbortSignal;
}): Promise<FootContactSummary | undefined> {
  const { session, spec, shot, quality, log } = opts;
  if (!shot.characters.length) return undefined;
  const t = Date.now();
  const payload = opts.payload ?? buildPayload(spec, shot, quality, opts.models);
  const text = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);
  let m: Awaited<ReturnType<typeof measureShotFeet>>;
  try {
    if (!opts.payload) await session.load(payload);
    m = await measureShotFeet(session, payload, opts.frames, {
      signal: opts.signal,
      onRetry: (e) => log.warn('foot contact: the measurement failed; trying again on a new page', { shot: shot.id, error: text(e) }),
    });
  } catch (e) {
    opts.signal?.throwIfAborted();
    log.warn('foot contact not measured: the shot has no record of it (QC reports it; the next run measures the shot again)', { shot: shot.id, error: text(e) });
    return undefined;
  }
  const { owner } = opts;
  const tier = owner?.quality ?? `${quality.width}x${quality.height}`;
  const rel = ['qc', 'foot-contact', tier, `${shot.id}.json`];
  const file = path.join(outDir(spec.id).qc, ...rel.slice(1));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify({
      shot: shot.id,
      quality: tier,
      ...(owner?.key ? { key: owner.key } : {}),
      ...(owner?.runId ? { runId: owner.runId } : {}),
      locomotion: payload.locomotion.version,
      samples: m.samples,
      freshFrames: m.freshFrames,
      subFrames: m.subFrames,
      report: m.report,
    }) + '\n',
  );
  const summary = footContactSummary(payload, m.report, rel.join('/'));
  const r = m.report;
  log[summary.pass ? 'info' : 'warn']('foot contact measured', {
    shot: shot.id,
    locomotion: summary.locomotion,
    pass: summary.pass,
    driftMm: r.drift.max,
    penetrationMm: r.penetration.max,
    liftMm: r.lift.max,
    ikErrorMm: r.ikError.max,
    discontinuities: r.discontinuities.length,
    unexplainedLockLoss: r.lockLoss.unexplained.length,
    freshMismatchMm: r.freshMismatchMm,
    ...(r.unmeasured.length ? { unmeasured: r.unmeasured } : {}),
    ms: Date.now() - t,
  });
  return summary;
}

/** Render one shot (editorial frames + transition handle) to an intermediate MP4, streaming the frames into ffmpeg. */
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
  /** the run's cancel: checked before every frame and while the feet are measured; an abort removes the partial file and rethrows */
  signal?: AbortSignal;
  /** recorded in the foot-contact report */
  owner?: FeetReportOwner;
}): Promise<RenderShotResult> {
  const { session, spec, shot, timing, quality, outFile, log } = opts;
  opts.signal?.throwIfAborted();
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const t0 = Date.now();
  const payload = buildPayload(spec, shot, quality, opts.models);
  const diagnostics = await loadShot(session, payload, shot.id, log, t0);
  const tmp = outFile + '.partial.mp4';
  const enc = ffmpegPipe(['-f', 'image2pipe', '-framerate', String(spec.format.fps), '-c:v', 'png', '-i', '-', ...INTERMEDIATE_ARGS, '-r', String(spec.format.fps), '-an', tmp]);
  const total = timing.renderFrames;
  const tr = Date.now();
  try {
    for (let f = 0; f < total; f++) {
      opts.signal?.throwIfAborted();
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
  const framing = await inspectFraming(session, shot, timing);
  const msPerFrame = (Date.now() - tr) / total;
  let footContact: FootContactSummary | undefined;
  try {
    footContact = await measureFeet({ session, spec, shot, quality, payload, frames: total, owner: opts.owner, log, signal: opts.signal });
  } catch (e) {
    // only an abort ends here: a measurement that fails leaves the finished encode alone
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  fs.renameSync(tmp, outFile);
  const seconds = (Date.now() - t0) / 1000;
  return { file: outFile, frames: total, seconds, msPerFrame, diagnostics, framing, ...(footContact ? { footContact } : {}) };
}

async function loadShot(session: RuntimeSession, payload: RuntimeShot, shotId: string, log: Logger, t0: number) {
  const diagnostics = await session.load(payload);
  if (diagnostics.unknownTracks.length) log.warn('tracks reference unknown controls', { shot: shotId, unknown: diagnostics.unknownTracks });
  log.info('shot scene built', { shot: shotId, meshes: diagnostics.drawCalls, triangles: diagnostics.triangles, loadMs: Date.now() - t0 });
  return diagnostics;
}

/** Character framing at 25 %, 50 % and 75 % of the editorial frames; only once every frame exists. */
async function inspectFraming(session: RuntimeSession, shot: ShotSpec, timing: TimelineShot): Promise<RenderShotResult['framing']> {
  const framing: RenderShotResult['framing'] = [];
  if (shot.characters.length)
    for (const q of [0.25, 0.5, 0.75]) {
      const frame = Math.min(timing.frames - 1, Math.round(timing.frames * q));
      framing.push({ frame, views: await session.inspect(frame) });
    }
  return framing;
}

/** `f0063`: a frame as logs name it. */
const frameLabel = (f: number) => frameName(f).slice(0, -4);
const sha256 = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

/** The overlap canary of a frame-level resume: one recorded frame rendered again in the fresh session. */
export interface OverlapCanary {
  frame: number;
  /** the new render equals the record: the session continues from the first missing frame */
  match: boolean;
  /** sha256 of the frame as recorded */
  recorded: string;
  /** sha256 of the frame rendered again */
  rendered: string;
}

/**
 * The frame the overlap canary renders again: the last recorded frame before the first frame to render (the frame an
 * interrupted sequential render wrote last), else the last recorded frame. null when nothing is recorded.
 */
export function canaryFrame(m: Pick<FrameManifestV2, 'frames'>, todo: readonly number[]): number | null {
  const recorded = Object.keys(m.frames)
    .map(frameIndex)
    .filter((f): f is number => f !== null)
    .sort((a, b) => a - b);
  if (!recorded.length) return null;
  const first = todo.length ? Math.min(...todo) : Infinity;
  const before = recorded.filter((f) => f < first);
  return before.length ? before[before.length - 1] : recorded[recorded.length - 1];
}

export interface RenderShotFramesResult {
  /** the frame folder */
  dir: string;
  /** frames in the shot */
  frames: number;
  /** frames this call rendered and recorded (ascending) */
  rendered: number[];
  /** frames of earlier attempts that were kept (0 after a canary mismatch) */
  reused: number;
  seconds: number;
  /** render time per frame this call rendered, the canary included (0 when none) */
  msPerFrame: number;
  diagnostics: Awaited<ReturnType<RuntimeSession['load']>>;
  framing: RenderShotResult['framing'];
  /** the overlap canary, when this was a frame-level resume */
  canary?: OverlapCanary;
  /** a selected-frame re-render: frames whose new PNG differs from the record they replaced (determinism canary) */
  nondeterministic: number[];
  /** frame files deleted during the render (a canary mismatch, M4); those the caller deleted before it are not counted */
  discarded: number;
  /** M4: a nondeterministic frame made the whole shot render again from a fresh load (nothing was spliced) */
  rerendered?: boolean;
  /** foot contact of the drawn characters; absent for a shot without characters */
  footContact?: FootContactSummary;
}

/**
 * Render frames of one shot into its kept-frame folder (frames.ts): each frame is written atomically and recorded under
 * the set's key, so an interrupted render resumes from its last recorded frame. The folder must have been prepared for
 * `set` (prepareFrames); `todo` are the frames to render. After the last frame, the foot contact of the characters is
 * measured (measureFeet).
 *
 * `resume`: frames of an earlier attempt are kept. The overlap canary runs first: the last recorded frame is rendered
 * again in this fresh session and compared with its record; on a mismatch every frame is discarded, the log says
 * `seek-nondeterministic S05 f0063`, and the shot is rendered again from frame 0 after a fresh load (the caller records
 * the event). `previous`: a selected-frame re-render; each new frame's picture is compared with the one it replaced and a
 * difference is logged as `nondeterministic frame S05/f0042` and (M4) the whole shot is rendered again from a fresh load:
 * new frames are never spliced between old ones (`rerendered`; the caller records a QC warning).
 *
 * A frame whose render throws gets a failure record; the FRAME_ATTEMPTS-th failure of one frame throws FrameFailedError.
 * An abort (`signal`) is not a failure. The records reach the disk however the loop ends. Encoding is the caller's
 * (encode-frames.ts), after validateSequence.
 */
export async function renderShotFrames(opts: {
  session: RuntimeSession;
  spec: ProductionSpec;
  shot: ShotSpec;
  timing: TimelineShot;
  quality: QualityProfile;
  models?: Record<string, string>;
  dir: string;
  set: FrameSetSpec;
  todo: readonly number[];
  resume?: boolean;
  previous?: ReadonlyMap<number, ForgottenFrame>;
  log: Logger;
  signal?: AbortSignal;
  onFrame?: (frame: number, total: number) => void;
  /** renders one frame to PNG bytes; default `session.renderPng` (tests inject one) */
  renderFrame?: (frame: number) => Promise<Buffer>;
  /** the shot's render key, recorded in its foot-contact report */
  shotKey?: string;
  /** M4, before the kept frames of a nondeterministic shot are discarded: the caller records it (journal, retry) */
  onNondeterministic?: (frames: number[]) => void;
}): Promise<RenderShotFramesResult> {
  const { session, spec, shot, timing, quality, dir, set, log } = opts;
  const total = timing.renderFrames;
  if (set.total !== total) throw new Error(`frames: the set of ${shot.id} has ${set.total} frames, the shot ${total}`);
  const render = opts.renderFrame ?? ((f: number) => session.renderPng(f));
  opts.signal?.throwIfAborted();
  const t0 = Date.now();
  const payload = buildPayload(spec, shot, quality, opts.models);
  let diagnostics = await loadShot(session, payload, shot.id, log, t0);
  let todo = [...opts.todo].sort((a, b) => a - b);
  let reused = total - todo.length;
  let canary: OverlapCanary | undefined;
  const rendered: number[] = [];
  const nondeterministic: number[] = [];
  let rerendered = false;
  let discarded = 0;
  let renders = 0;
  let renderMs = 0;
  const timed = async (f: number) => {
    const t = Date.now();
    const png = await render(f);
    const ms = Date.now() - t;
    renders++;
    renderMs += ms;
    return { png, ms };
  };
  let failure: unknown;
  try {
    if (opts.resume && todo.length < total) {
      const m = readManifest(dir);
      const c = m && m.key === set.key ? canaryFrame(m, todo) : null;
      if (m && c !== null) {
        const rec = m.frames[frameName(c)];
        const { png } = await timed(c);
        canary = { frame: c, match: sha256(png) === rec.sha256, recorded: rec.sha256, rendered: sha256(png) };
        if (canary.match) log.info('frames: overlap canary matches; resuming', { shot: shot.id, frame: frameLabel(c), from: todo[0] });
        else {
          log.warn(`seek-nondeterministic ${shot.id} ${frameLabel(c)}`, {
            shot: shot.id,
            frame: c,
            recorded: rec.sha256,
            rendered: canary.rendered,
            action: 'every kept frame of the shot is discarded; rendering again from frame 0',
          });
          discarded += discardedFrames(prepareFrames(dir, set, { discard: true }).discarded);
          diagnostics = await loadShot(session, payload, shot.id, log, Date.now());
          todo = Array.from({ length: total }, (_, f) => f);
          reused = 0;
        }
      }
    }
    /** Render, write and record one frame; a frame whose render throws gets its failure record. */
    const keep = async (f: number) => {
      opts.signal?.throwIfAborted();
      let out: { png: Buffer; ms: number };
      try {
        out = await timed(f);
      } catch (e) {
        if (opts.signal?.aborted) throw e;
        const msg = e instanceof Error ? e.message : String(e);
        const failed = recordFailedFrame(dir, f, set.key, msg);
        log.warn('frame failed', { shot: shot.id, frame: frameLabel(f), attempts: failed.attempts, error: msg });
        if (failed.attempts >= FRAME_ATTEMPTS) throw new FrameFailedError(shot.id, f, failed.attempts, failed.error);
        throw e;
      }
      const rec = writeFrame(dir, f, out.png, set.runId, out.ms);
      recordFrame(dir, f, set.key, rec);
      return { png: out.png, rec };
    };
    for (const f of todo) {
      const { png, rec } = await keep(f);
      const old = opts.previous?.get(f);
      if (old && !samePicture(old, png)) {
        nondeterministic.push(f);
        log.warn(`nondeterministic frame ${shot.id}/${frameLabel(f)}`, { shot: shot.id, frame: f, recorded: old.sha256, rendered: rec.sha256 });
      }
      rendered.push(f);
      opts.onFrame?.(f, total);
    }
    if (nondeterministic.length) {
      // M4: a frame that drew differently from its record means the kept frames around it cannot be trusted to match
      // it; the whole shot renders again from a fresh load, never a splice of new frames between old ones
      log.warn(`nondeterministic shot ${shot.id}: rendering every frame again from a fresh load`, { shot: shot.id, frames: nondeterministic });
      opts.onNondeterministic?.([...nondeterministic]);
      discarded += discardedFrames(prepareFrames(dir, set, { discard: true }).discarded);
      diagnostics = await loadShot(session, payload, shot.id, log, Date.now());
      rendered.length = 0;
      reused = 0;
      rerendered = true;
      for (let f = 0; f < total; f++) {
        await keep(f);
        rendered.push(f);
        opts.onFrame?.(f, total);
      }
    }
  } catch (e) {
    failure = e;
  }
  // the records reach the disk however the loop ended; a failing flush never hides the loop's own error
  try {
    closeFrames(dir);
  } catch (e) {
    if (failure === undefined) failure = e;
    else log.error('frames: the manifest could not be written after a failed render', { shot: shot.id, error: e instanceof Error ? e.message : String(e) });
  }
  if (failure !== undefined) throw failure;
  const framing = await inspectFraming(session, shot, timing);
  const footContact = await measureFeet({
    session,
    spec,
    shot,
    quality,
    payload,
    frames: total,
    owner: { quality: set.quality, ...(opts.shotKey ? { key: opts.shotKey } : {}), runId: set.runId },
    log,
    signal: opts.signal,
  });
  return {
    dir,
    frames: total,
    rendered,
    reused,
    seconds: (Date.now() - t0) / 1000,
    msPerFrame: renders ? renderMs / renders : 0,
    diagnostics,
    framing,
    ...(canary ? { canary } : {}),
    nondeterministic,
    discarded,
    ...(rerendered ? { rerendered } : {}),
    ...(footContact ? { footContact } : {}),
  };
}
