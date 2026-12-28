/**
 * Which render backend draws each shot of a run (the backends themselves: render-backends/, ADR-046,
 * docs/production/adr/ADR-046-render-backend-interface.md).
 *
 * The fallback backend (Three.js) is the default and draws every shot unless all of these hold for a shot:
 *   1. the shot asks for another backend (`render.backend` in the spec, or no `render.backend` and
 *      config/render.json backends.default names it);
 *   2. that backend is switched on (its `switch`: Cycles by config/render.json backends.cycles.enabled, or FAE_CYCLES=1);
 *   3. the backend can perform the shot (its `blockers`: Cycles needs a cinematic build, implemented actions and props);
 *   4. the backend is available on this machine (its `prepare`: Cycles needs a usable Blender).
 * When 1 holds but 2–4 do not, the shot falls back and the reason is logged and returned, so the run record says
 * which backend drew what. A device the configuration demands but the machine lacks ("gpu" without a GPU) is a
 * configuration error, not a fallback.
 */
import type { ProductionSpec } from '../core/schema.js';
import type { Logger } from '../core/logger.js';
import { loadRenderConfig, type RenderBackendName } from '../core/config.js';
import { resolveLook } from '../core/look/index.js';
import type { RunQuality } from '../engines/cycles/index.js';
import type { CheckResult } from '../engines/qc/index.js';
import { RENDER_BACKENDS, backendOf, fallbackBackend } from './render-backends/index.js';
import type { BackendShotRecord, RenderBackend, ShotPlan } from './render-backends/types.js';
import type { CyclesShotPlan } from './render-backends/cycles.js';
import type { ThreeShotPlan } from './render-backends/threejs.js';

export { CONTACT_PASS_MM, CONTACT_WARN_MM } from './render-backends/cycles.js';
export type { BackendShotRecord } from './render-backends/types.js';

/** The plan of one shot, for the two backends of today (a registered backend's plan is a ShotPlan). */
export type ShotBackend = ThreeShotPlan | CyclesShotPlan;

export interface BackendPlan {
  shots: Record<string, ShotPlan>;
  /** One line per shot that asked for another backend and did not get it. */
  fallbacks: string[];
}

/**
 * Pure part of the decision (steps 1–3) for one backend: which shots want it and which of those may have it. A shot
 * without `render.backend` takes `defaultBackend` (config/render.json backends.default).
 */
export function backendCandidates(spec: ProductionSpec, backend: RenderBackend, enabled: boolean, defaultBackend: string): { wanted: string[]; refused: Record<string, string> } {
  const wanted: string[] = [];
  const refused: Record<string, string> = {};
  for (const shot of spec.shots) {
    if ((shot.render?.backend ?? defaultBackend) !== backend.name) continue;
    if (!enabled) {
      refused[shot.id] = backend.switch?.off ?? `${backend.label} backend is switched off`;
      continue;
    }
    const blockers = backend.blockers(spec, shot);
    if (blockers.length) refused[shot.id] = `not supported by the ${backend.label} backend: ${blockers.join('; ')}`;
    else wanted.push(shot.id);
  }
  return { wanted, refused };
}

/** backendCandidates for the Cycles backend (estimate, preflight, the production plan and character preparation ask it). */
export function cyclesCandidates(spec: ProductionSpec, enabled: boolean, defaultBackend: RenderBackendName): { wanted: string[]; refused: Record<string, string> } {
  return backendCandidates(spec, backendOf('cycles'), enabled, defaultBackend);
}

/** The backends a shot may ask for besides the fallback (in registry order). */
const optIn = (registry: readonly RenderBackend[]) => registry.filter((b) => !b.fallback);

/** Whether a shot has a graded look; null for a look that cannot be resolved, which is an error that the story validator names. */
function graded(spec: ProductionSpec, shot: ProductionSpec['shots'][number]): boolean | null {
  try {
    return !!resolveLook(spec.look, shot.look, shot.environment.template)?.grade;
  } catch {
    return null;
  }
}

/**
 * A film of both renderers whose Cycles shots have no graded look: without one, Cycles develops a shot with AgX and no
 * grade, and Three.js with ACES Filmic and the grade of the series (docs/LIGHTING.md), so the picture changes at the
 * cut although nothing in the scene does. Nothing: every shot of the film is drawn by one renderer, or the Cycles shots
 * name a look with a grade, which both renderers draw from the same curves. The spec does not say whether Cycles is on
 * (backendIssues), so the message names it as the condition: with Cycles off, Three.js draws the whole film.
 */
function viewMixIssues(spec: ProductionSpec, registry: readonly RenderBackend[], defaultBackend: string): Array<{ severity: 'warning'; shot: string; message: string }> {
  const cycles = registry.find((b) => b.name === 'cycles');
  const drawn = cycles ? backendCandidates(spec, cycles, true, defaultBackend).wanted : [];
  const plain = spec.shots.filter((s) => drawn.includes(s.id) && graded(spec, s) === false);
  const others = spec.shots.filter((s) => !drawn.includes(s.id));
  if (!plain.length || !others.length) return [];
  const ids = (shots: typeof plain) => shots.map((s) => s.id).join(', ');
  return [
    {
      severity: 'warning',
      shot: plain[0].id,
      message: `with Cycles on, it draws ${ids(plain)} without a graded look (AgX, no grade) and Three.js draws ${ids(others)}: the picture changes at the cut. Give the Cycles shots a look with a grade, or draw the film with one renderer`,
    },
  ];
}

/**
 * Validator view (`fae validate`): a shot that asks for another backend (by `render.backend`, or by backends.default
 * when it names no backend) but would be drawn by the fallback, and a film that changes its picture with its renderer
 * (viewMixIssues). Warnings, not errors — the film still renders. Whether a backend is switched on is a property of the
 * session, not the spec, so it is not reported here (the run logs it).
 */
export function backendIssues(spec: ProductionSpec, registry: readonly RenderBackend[] = RENDER_BACKENDS): Array<{ severity: 'warning'; shot: string; message: string }> {
  const explicit = (id: string) => spec.shots.find((s) => s.id === id)?.render?.backend !== undefined;
  const fallback = fallbackBackend(registry);
  const defaultBackend = loadRenderConfig().backends.default;
  const refused = optIn(registry).flatMap((b) =>
    Object.entries(backendCandidates(spec, b, true, defaultBackend).refused).map(([shot, why]) => ({
      severity: 'warning' as const,
      shot,
      message: `${explicit(shot) ? 'render.backend' : 'backends.default'} "${b.name}" → ${fallback.label}: ${why}`,
    })),
  );
  return [...refused, ...viewMixIssues(spec, registry, defaultBackend)];
}

/** Decide the backend of every shot of a run (steps 1–4 above), asking each registered backend. */
export async function planBackends(
  spec: ProductionSpec,
  quality: RunQuality,
  log: Logger,
  env: NodeJS.ProcessEnv = process.env,
  registry: readonly RenderBackend[] = RENDER_BACKENDS,
): Promise<BackendPlan> {
  const cfg = loadRenderConfig();
  const fallback = fallbackBackend(registry);
  const base = await fallback.prepare({ spec, quality, shots: spec.shots.map((s) => s.id), log, env, cfg });
  if ('refused' in base) throw new Error(`the fallback render backend ${fallback.name} cannot run: ${base.refused}`);
  const shots: Record<string, ShotPlan> = Object.fromEntries(spec.shots.map((s) => [s.id, { ...base.plan }]));
  const known = new Set(registry.map((b) => b.name));
  for (const s of spec.shots) {
    const asked = s.render?.backend ?? cfg.backends.default;
    if (!known.has(asked)) shots[s.id] = { ...base.plan, fallback: `no render backend named "${asked}" is registered` };
  }
  for (const b of optIn(registry)) {
    const { wanted, refused } = backendCandidates(spec, b, b.switch ? b.switch.on(env, cfg) : true, cfg.backends.default);
    for (const [id, why] of Object.entries(refused)) shots[id] = { ...base.plan, fallback: why };
    if (!wanted.length) continue;
    const prepared = await b.prepare({ spec, quality, shots: wanted, log, env, cfg });
    for (const id of wanted) shots[id] = 'refused' in prepared ? { ...base.plan, fallback: prepared.refused } : { ...prepared.plan };
  }
  const fallbacks = Object.entries(shots).flatMap(([id, b]) => (b.fallback ? [`${id}: ${b.fallback}`] : []));
  for (const f of fallbacks) log.warn(`shot falls back to the ${fallback.label} backend`, { detail: f });
  return { shots, fallbacks };
}

/**
 * QC checks for the backends: which backend drew each shot (shared), then each backend's own checks (Cycles: whether
 * it kept every character's identity, how close hands came to their targets, and the adapter's warnings). Technical
 * checks only: a pass says nothing about how a shot looks.
 */
export function backendChecks(spec: ProductionSpec, shots: Record<string, BackendShotRecord | undefined>, registry: readonly RenderBackend[] = RENDER_BACKENDS): CheckResult[] {
  const out: CheckResult[] = [];
  const fallback = fallbackBackend(registry);
  const by = (b: string) => spec.shots.filter((s) => (shots[s.id]?.backend ?? fallback.name) === b).map((s) => s.id);
  const fallbacks = spec.shots.filter((s) => shots[s.id]?.fallback).map((s) => `${s.id}: ${shots[s.id]!.fallback}`);
  out.push({
    id: 'render-backends',
    title: 'Every shot drawn by the backend it asked for',
    status: fallbacks.length ? 'warn' : 'pass',
    detail: `${registry.map((b) => `${b.label.toLowerCase()}: ${by(b.name).join(', ') || '—'}`).join('; ')}${fallbacks.length ? `; fell back: ${fallbacks.join(' | ')}` : ''}`,
  });
  for (const b of registry) out.push(...b.checks(spec, shots));
  return out;
}
