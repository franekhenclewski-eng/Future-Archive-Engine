/**
 * Ambient occlusion calibration of the Three.js renderer (docs/LIGHTING.md, "Ambient calibration").
 *
 * Three.js adds the ambient fill (hemisphere lights and the environment probe) everywhere, unoccluded, and scales it
 * by the rig's `threejsOcclusion` (0.35 for interiors, 0.9 for the exterior). Cycles gets the same fill as world
 * light divided by that factor (contract look.ambientScale), so its walls and ceilings occlude it: how much reaches
 * the subject is decided by the geometry. A rig's single factor therefore fits some rooms and not others.
 *
 * The cinematic reference suite measures it per shot: the ambient group rendered alone in both renderers (lookref
 * --lights … --groups=ambient), Cycles / Three.js luminance ratio r on the figure (on the frame without a figure).
 * The geometric visibility of the world light at the subject is v = r × the rig's factor used in that render. Using
 * v as the Three.js factor makes the ambient solo equal in both renderers for that shot; Cycles does not change (its
 * world light does not depend on the factor).
 *
 * Rules: the factor never exceeds 1 (raising ambient to stand in for bounce light would fake global illumination);
 * a table version is frozen once published (a re-measurement is a new version), so a spec naming "set@1.0.0" renders
 * the same forever. Opt-in through the spec (look.ambientOcclusion); no production uses it by default and the
 * validator refuses it in ARCHIVE productions.
 */

export interface OcclusionMeasurement {
  shot: string;
  /** environment template of the shot */
  environment: string;
  /** region the ratio was measured on */
  region: 'figure' | 'frame';
  /** Cycles / Three.js luminance of the ambient solo */
  ratio: number;
  /** the rig's threejsOcclusion in that render */
  rigOcclusion: number;
  /** lookref run (output/testbed-cinematic-reference/lookref/<run>) */
  run: string;
}

export interface OcclusionTable {
  version: string;
  measurements: OcclusionMeasurement[];
}

/** Visibility of one measurement: the Three.js factor that would have matched Cycles (capped at 1). */
export function visibility(m: OcclusionMeasurement): number {
  return Math.min(1, m.ratio * m.rigOcclusion);
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
};

/** Per environment: the median visibility of its measured shots, rounded to 0.01, never above 1. */
export function tableDefaults(t: OcclusionTable): Record<string, number> {
  const by: Record<string, number[]> = {};
  for (const m of t.measurements) (by[m.environment] ??= []).push(visibility(m));
  return Object.fromEntries(Object.entries(by).map(([env, vs]) => [env, Math.min(1, Math.max(0.01, Math.round(median(vs) * 100) / 100))]));
}

const R1 = '20261205-115820';
const R2 = '20261206-080514';

/** Published tables. Never edit a published version: add a new one. */
export const OCCLUSION_TABLES: OcclusionTable[] = [
  {
    version: '1.0.0',
    measurements: [
      { shot: 'S01', environment: 'lab-interior', region: 'figure', ratio: 0.4, rigOcclusion: 0.35, run: R1 },
      { shot: 'S03', environment: 'lab-interior', region: 'frame', ratio: 0.19, rigOcclusion: 0.35, run: R1 },
      { shot: 'S09', environment: 'lab-interior', region: 'figure', ratio: 0.88, rigOcclusion: 0.35, run: R1 },
      { shot: 'S02', environment: 'control-center', region: 'figure', ratio: 0.62, rigOcclusion: 0.35, run: R1 },
      { shot: 'S05', environment: 'biotech-lab', region: 'figure', ratio: 0.85, rigOcclusion: 0.35, run: R1 },
      { shot: 'S10', environment: 'station-exterior', region: 'figure', ratio: 0.89, rigOcclusion: 0.9, run: R1 },
      { shot: 'S04', environment: 'service-corridor', region: 'figure', ratio: 0.38, rigOcclusion: 0.35, run: R2 },
      { shot: 'S06', environment: 'lab-interior', region: 'frame', ratio: 0.15, rigOcclusion: 0.35, run: R2 },
      { shot: 'S07', environment: 'control-center', region: 'figure', ratio: 0.6, rigOcclusion: 0.35, run: R2 },
      { shot: 'S08', environment: 'control-center', region: 'figure', ratio: 0.38, rigOcclusion: 0.35, run: R2 },
    ],
  },
];

/** Resolve a spec's `look.ambientOcclusion` for a shot in `environment`. Throws when it cannot. */
export function resolveAmbientOcclusion(sel: number | string, environment?: string): { value: number; source: string } {
  if (typeof sel === 'number') {
    if (!(sel > 0 && sel <= 1)) throw new Error(`look.ambientOcclusion ${sel} must be in (0, 1]`);
    return { value: sel, source: 'shot' };
  }
  const m = /^set@(\d+\.\d+\.\d+)$/.exec(sel);
  if (!m) throw new Error(`look.ambientOcclusion "${sel}": expected a number or "set@<version>"`);
  const table = OCCLUSION_TABLES.find((t) => t.version === m[1]);
  if (!table) throw new Error(`look.ambientOcclusion "${sel}": no occlusion table ${m[1]} (versions: ${OCCLUSION_TABLES.map((t) => t.version).join(', ')})`);
  if (!environment) throw new Error(`look.ambientOcclusion "${sel}" needs the shot's environment`);
  const value = tableDefaults(table)[environment];
  if (value === undefined) throw new Error(`look.ambientOcclusion "${sel}": occlusion table ${m[1]} has no measurement for environment "${environment}"; give a number`);
  return { value, source: `set@${m[1]}:${environment}` };
}
