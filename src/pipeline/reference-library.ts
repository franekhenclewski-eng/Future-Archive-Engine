/**
 * Master reference library (docs/REFERENCE_LIBRARY.md): the controlled scenes every visual change is judged against.
 *
 * `testbeds/reference-library.json` lists each scene: the testbed shot, the categories it covers, its renderers, a
 * hash of its configuration (the shot's visual spec, its environment version, its cast, the shot that gives its scene
 * the seed, and the production format and seed), its reference output (the run it was measured in and the measurements), its known limitations and its
 * history. A changed scene must get a new version with a history entry (tests/reference-library.test.ts compares the
 * hashes), so every change to a reference is traceable.
 *
 * `compareToReference` checks a new lookref run against the recorded measurements (limits: style.ts referenceQc):
 * the regression protection of the acceptance gate (docs/ACCEPTANCE_GATE.md, G).
 */
import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../core/paths.js';
import { firstOfScene } from '../core/scenes.js';
import { parseProductionSpec, type ProductionSpec } from '../core/schema.js';
import { referenceQc } from '../core/style.js';
import { environments } from '../engines/render/index.js';
import { NON_VISUAL_SHOT_FIELDS } from './cache.js';
import { hashJson } from './production.js';

/** The coverage the brief (§6) asks of the library. */
export const REFERENCE_CATEGORIES = [
  'lab',
  'spaceship',
  'industrial',
  'corridor',
  'material-closeup',
  'glass',
  'metal',
  'character',
  'rim',
  'smoke-steam',
  'night',
  'dark',
  'high-contrast',
  'indirect-light',
  'deep-atmosphere',
  'moving-subject',
  'moving-camera',
] as const;
export type ReferenceCategory = (typeof REFERENCE_CATEGORIES)[number];

export interface RegionReference {
  luminance: number;
  lab: [number, number, number];
}
export type RendererReference = Partial<Record<'frame' | 'figure' | 'set' | 'reflective', RegionReference>>;
export type ReferenceMetrics = Partial<Record<'threejs' | 'cycles', RendererReference>>;

export interface ReferenceEntry {
  id: string;
  version: string;
  testbed: string;
  shot: string;
  covers: ReferenceCategory[];
  renderers: Array<'threejs' | 'cycles'>;
  /** how the reference output is produced: a lookref still or a temporal benchmark window */
  kind: 'lookref' | 'temporal';
  configHash: string;
  reference?: {
    run: string;
    quality: string;
    commit?: string;
    /** a committed image of the reference output (small JPEG in docs/) */
    image?: string;
    metrics?: ReferenceMetrics;
  };
  limitations: string[];
  history: Array<{ version: string; date: string; change: string }>;
}

export interface ReferenceLibrary {
  version: string;
  entries: ReferenceEntry[];
}

export const LIBRARY_FILE = path.join(paths.root, 'testbeds', 'reference-library.json');

export function loadLibrary(file = LIBRARY_FILE): ReferenceLibrary {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as ReferenceLibrary;
}

export function loadTestbed(id: string): ProductionSpec {
  return parseProductionSpec(JSON.parse(fs.readFileSync(path.join(paths.root, 'testbeds', id, 'project.json'), 'utf8')));
}

/** Hash of everything that defines how a reference shot looks (16 hex). */
export function shotConfigHash(spec: ProductionSpec, shotId: string): string {
  const shot = spec.shots.find((s) => s.id === shotId);
  if (!shot) throw new Error(`${spec.id}: no shot ${shotId}`);
  const visual: Record<string, unknown> = { ...shot };
  for (const k of NON_VISUAL_SHOT_FIELDS) delete visual[k];
  delete visual.beat;
  const cast = shot.characters.map((c) => spec.cast.find((m) => m.id === c.cast)?.character ?? c.cast);
  const environmentVersion = environments[shot.environment.template]?.version ?? 'unknown';
  // the set is drawn from the seed of its scene: the shot that gives it, where that is another one (as visualShotKey has it)
  const idx = spec.shots.indexOf(shot);
  const first = firstOfScene(spec, idx);
  return hashJson({ visual, cast, environmentVersion, format: spec.format, seed: spec.seed, ...(first === idx ? {} : { setOf: first }), look: spec.look ?? null }).slice(0, 16);
}

/** Everything wrong with the library against the testbeds on disk (empty = consistent). */
export function libraryIssues(lib: ReferenceLibrary, load: (id: string) => ProductionSpec = loadTestbed): string[] {
  const out: string[] = [];
  const ids = new Set<string>();
  for (const e of lib.entries) {
    if (ids.has(e.id)) out.push(`${e.id}: duplicate id`);
    ids.add(e.id);
    let spec: ProductionSpec;
    try {
      spec = load(e.testbed);
    } catch (err) {
      out.push(`${e.id}: testbed ${e.testbed} cannot be read (${(err as Error).message})`);
      continue;
    }
    if (!spec.shots.some((s) => s.id === e.shot)) {
      out.push(`${e.id}: ${e.testbed} has no shot ${e.shot}`);
      continue;
    }
    const now = shotConfigHash(spec, e.shot);
    if (now !== e.configHash) out.push(`${e.id}: ${e.testbed} ${e.shot} changed (config ${e.configHash} → ${now}); publish a new version with a history entry and re-record its reference`);
    if (e.history.at(-1)?.version !== e.version) out.push(`${e.id}: the last history entry must be version ${e.version}`);
    if (!e.limitations.length) out.push(`${e.id}: state its limitations (or "none known")`);
  }
  for (const c of REFERENCE_CATEGORIES) if (!lib.entries.some((e) => e.covers.includes(c))) out.push(`category ${c} is not covered`);
  return out;
}

const r4 = (x: number) => Math.round(x * 10000) / 10000;

/** The reference measurements of one shot in a lookref report (report.json). */
export interface LookrefReport {
  runId?: string;
  quality?: string;
  commit?: string;
  shots: Record<string, { metrics?: Record<string, Record<string, { luminance: number; lab: number[] }>> }>;
}

export function metricsFromLookref(report: LookrefReport, shot: string): ReferenceMetrics {
  const m = report.shots[shot]?.metrics ?? {};
  const pick = (k: string): RendererReference | undefined => {
    const src = m[k];
    if (!src) return undefined;
    const out: RendererReference = {};
    for (const reg of ['frame', 'figure', 'set', 'reflective'] as const) if (src[reg]) out[reg] = { luminance: src[reg].luminance, lab: src[reg].lab.map(r4) as [number, number, number] };
    return out;
  };
  const threejs = pick('threejs-look');
  const cycles = pick('cycles-look');
  return { ...(threejs ? { threejs } : {}), ...(cycles ? { cycles } : {}) };
}

export interface ReferenceDeviation {
  renderer: 'threejs' | 'cycles';
  region: string;
  metric: 'luminance' | 'deltaE';
  reference: number;
  /** null: the run has no measurement of this region (never ok) */
  now: number | null;
  limit: number;
  ok: boolean;
}

/**
 * Compare measurements of a new run with an entry's recorded reference: every region of the reference gives a
 * deviation per metric. A region or a renderer the run lacks was not measured, which is not a match.
 */
export function compareToReference(ref: ReferenceMetrics | undefined, now: ReferenceMetrics | undefined): ReferenceDeviation[] {
  const out: ReferenceDeviation[] = [];
  for (const renderer of ['threejs', 'cycles'] as const) {
    for (const [region, ra] of Object.entries(ref?.[renderer] ?? {})) {
      if (!ra) continue;
      const rb = now?.[renderer]?.[region as keyof RendererReference];
      if (!rb) {
        out.push({ renderer, region, metric: 'luminance', reference: ra.luminance, now: null, limit: referenceQc.maxLuminanceDrift, ok: false });
        out.push({ renderer, region, metric: 'deltaE', reference: 0, now: null, limit: referenceQc.maxDeltaE, ok: false });
        continue;
      }
      const rel = ra.luminance > 0 ? Math.abs(rb.luminance / ra.luminance - 1) : Math.abs(rb.luminance);
      out.push({ renderer, region, metric: 'luminance', reference: ra.luminance, now: rb.luminance, limit: referenceQc.maxLuminanceDrift, ok: rel <= referenceQc.maxLuminanceDrift });
      const dE = Math.hypot(ra.lab[0] - rb.lab[0], ra.lab[1] - rb.lab[1], ra.lab[2] - rb.lab[2]);
      out.push({ renderer, region, metric: 'deltaE', reference: 0, now: r4(dE), limit: referenceQc.maxDeltaE, ok: dE <= referenceQc.maxDeltaE });
    }
  }
  return out;
}
