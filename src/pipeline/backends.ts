/**
 * Which render backend draws each shot of a run.
 *
 * Three.js is the default and draws every shot unless all of these hold for a shot:
 *   1. the shot asks for it (`render.backend: "cycles"` in the spec, or no `render.backend` and config/render.json
 *      backends.default is "cycles");
 *   2. the Cycles backend is switched on (config/render.json backends.cycles.enabled, or FAE_CYCLES=1);
 *   3. the backend can perform the shot (cyclesBlockers: cinematic build, implemented actions and props);
 *   4. a usable Blender is installed (findBlender).
 * When 1 holds but 2–4 do not, the shot falls back to Three.js and the reason is logged and returned, so the run
 * record says which backend drew what. A device the configuration demands but the machine lacks ("gpu" without a
 * GPU) is a configuration error, not a fallback.
 */
import type { ProductionSpec } from '../core/schema.js';
import type { Logger } from '../core/logger.js';
import { cyclesEnabled, loadRenderConfig, type RenderBackendName } from '../core/config.js';
import { chooseDevice, cyclesAssetPinsHash, cyclesBlockers, cyclesSourceHash, detectHardware, findBlender, profileFor, type BlenderInstall, type RunQuality } from '../engines/cycles/index.js';
import type { RenderProfileSpec } from '../core/scene-contract.js';
import { characters, identityHash } from '../engines/character/index.js';
import type { CheckResult } from '../engines/qc/index.js';

export type ShotBackend =
  { backend: 'threejs'; fallback?: string } | { backend: 'cycles'; blender: BlenderInstall; device: string; profile: { name: string; spec: RenderProfileSpec }; salt: Record<string, unknown> };

export interface BackendPlan {
  shots: Record<string, ShotBackend>;
  /** One line per shot that asked for Cycles and did not get it. */
  fallbacks: string[];
}

const DEVICES = ['auto', 'cpu', 'gpu'] as const;

/**
 * Pure part of the decision (steps 1–3): which shots want Cycles and which of those may have it. A shot without
 * `render.backend` takes `defaultBackend` (config/render.json backends.default).
 */
export function cyclesCandidates(spec: ProductionSpec, enabled: boolean, defaultBackend: RenderBackendName): { wanted: string[]; refused: Record<string, string> } {
  const wanted: string[] = [];
  const refused: Record<string, string> = {};
  for (const shot of spec.shots) {
    if ((shot.render?.backend ?? defaultBackend) !== 'cycles') continue;
    if (!enabled) {
      refused[shot.id] = 'Cycles backend is switched off (config/render.json backends.cycles.enabled; FAE_CYCLES=1 for one session)';
      continue;
    }
    const blockers = cyclesBlockers(spec, shot);
    if (blockers.length) refused[shot.id] = `not supported by the Cycles backend: ${blockers.join('; ')}`;
    else wanted.push(shot.id);
  }
  return { wanted, refused };
}

/**
 * Validator view (`fae validate`): a shot that asks for Cycles (by `render.backend`, or by backends.default when it
 * names no backend) but would be drawn by Three.js. Warnings, not errors — the film still renders, on Three.js.
 * Whether the flag is on is a property of the session, not the spec, so it is not reported here (the run logs it).
 */
export function backendIssues(spec: ProductionSpec): Array<{ severity: 'warning'; shot: string; message: string }> {
  const explicit = (id: string) => spec.shots.find((s) => s.id === id)?.render?.backend !== undefined;
  return Object.entries(cyclesCandidates(spec, true, loadRenderConfig().backends.default).refused).map(([shot, why]) => ({
    severity: 'warning',
    shot,
    message: `${explicit(shot) ? 'render.backend' : 'backends.default'} "cycles" → Three.js: ${why}`,
  }));
}

export async function planBackends(spec: ProductionSpec, quality: RunQuality, log: Logger, env: NodeJS.ProcessEnv = process.env): Promise<BackendPlan> {
  const cfg = loadRenderConfig();
  const shots: Record<string, ShotBackend> = Object.fromEntries(spec.shots.map((s) => [s.id, { backend: 'threejs' } as ShotBackend]));
  const { wanted, refused } = cyclesCandidates(spec, cyclesEnabled(env), cfg.backends.default);
  for (const [id, why] of Object.entries(refused)) shots[id] = { backend: 'threejs', fallback: why };
  if (wanted.length) {
    const found = findBlender(cfg, env);
    if (!found.install) {
      const why = `no usable Blender ≥ ${cfg.cycles.minVersion} (tried: ${found.tried.join(', ') || 'nothing'}; set FAE_BLENDER)`;
      for (const id of wanted) shots[id] = { backend: 'threejs', fallback: why };
    } else {
      const requested = env.FAE_CYCLES_DEVICE ?? cfg.cycles.device;
      if (!(DEVICES as readonly string[]).includes(requested)) throw new Error(`FAE_CYCLES_DEVICE / cycles.device must be one of ${DEVICES.join(', ')}, got "${requested}"`);
      const hw = await detectHardware(found.install.path);
      const device = chooseDevice(requested as (typeof DEVICES)[number], hw);
      const profile = profileFor(cfg, quality);
      // The device is not part of the key: CPU and GPU Cycles draw the same image (noise pattern aside), so switching
      // hardware does not invalidate finished shots. The profile, the Blender-side sources and the pinned assets are.
      const salt = { backend: 'cycles', source: cyclesSourceHash(), assets: cyclesAssetPinsHash(), profile, blender: found.install.version.split('.').slice(0, 2).join('.') };
      log.info('cycles backend', { shots: wanted, blender: found.install.version, device, profile: profile.name, cpu: hw.cpu, gpus: hw.gpus });
      for (const id of wanted) shots[id] = { backend: 'cycles', blender: found.install, device, profile, salt };
    }
  }
  const fallbacks = Object.entries(shots).flatMap(([id, b]) => (b.backend === 'threejs' && b.fallback ? [`${id}: ${b.fallback}`] : []));
  for (const f of fallbacks) log.warn('shot falls back to the Three.js backend', { detail: f });
  return { shots, fallbacks };
}

/** What QC needs from a shot's state record (see ShotState in runner.ts). */
export interface BackendShotRecord {
  backend?: 'threejs' | 'cycles';
  fallback?: string;
  cycles?: { identities: Record<string, string>; contactMaxMm?: number | null; warnings: string[] };
}

/** Contact error (fingertip to target, while fully reached) that QC accepts / still tolerates. */
export const CONTACT_PASS_MM = 10;
export const CONTACT_WARN_MM = 30;

/**
 * QC checks for the backends: which backend drew each shot, whether Cycles kept every character's identity, how
 * close hands came to their targets, and the adapter's warnings. Technical checks only: a pass says nothing about
 * how a shot looks.
 */
export function backendChecks(spec: ProductionSpec, shots: Record<string, BackendShotRecord | undefined>): CheckResult[] {
  const out: CheckResult[] = [];
  const by = (b: string) => spec.shots.filter((s) => (shots[s.id]?.backend ?? 'threejs') === b).map((s) => s.id);
  const fallbacks = spec.shots.filter((s) => shots[s.id]?.fallback).map((s) => `${s.id}: ${shots[s.id]!.fallback}`);
  out.push({
    id: 'render-backends',
    title: 'Every shot drawn by the backend it asked for',
    status: fallbacks.length ? 'warn' : 'pass',
    detail: `three.js: ${by('threejs').join(', ') || '—'}; cycles: ${by('cycles').join(', ') || '—'}${fallbacks.length ? `; fell back: ${fallbacks.join(' | ')}` : ''}`,
  });
  const cyc = spec.shots.filter((s) => shots[s.id]?.backend === 'cycles');
  if (!cyc.length) return out;
  const drift: string[] = [];
  for (const shot of cyc) {
    const got = shots[shot.id]!.cycles?.identities ?? {};
    for (const c of shot.characters) {
      const def = characters[spec.cast.find((m) => m.id === c.cast)?.character ?? ''];
      if (!def) continue;
      if (got[c.cast] !== identityHash(def)) drift.push(`${shot.id} ${c.cast}: built ${got[c.cast] ?? 'nothing'}, library ${identityHash(def)}`);
    }
  }
  out.push({
    id: 'cycles-identity',
    title: 'Cycles characters built from the current library definitions',
    status: drift.length ? 'fail' : 'pass',
    detail: drift.length ? drift.join('; ') : `${cyc.length} shot(s), identity hashes match`,
  });
  const contacts = cyc.map((s) => [s.id, shots[s.id]!.cycles?.contactMaxMm] as const).filter((x): x is readonly [string, number] => typeof x[1] === 'number');
  if (contacts.length) {
    const worst = Math.max(...contacts.map((c) => c[1]));
    out.push({
      id: 'cycles-contact',
      title: `Hands reach their targets (fingertip error ≤ ${CONTACT_PASS_MM} mm)`,
      status: worst <= CONTACT_PASS_MM ? 'pass' : worst <= CONTACT_WARN_MM ? 'warn' : 'fail',
      detail: contacts.map(([id, mm]) => `${id} ${mm} mm`).join(', '),
    });
  }
  const warnings = cyc.flatMap((s) => (shots[s.id]!.cycles?.warnings ?? []).map((w) => `${s.id}: ${w}`));
  out.push({ id: 'cycles-adapter', title: 'Cycles adapter performed everything the contract asked', status: warnings.length ? 'warn' : 'pass', detail: warnings.join(' | ') || 'no warnings' });
  return out;
}
