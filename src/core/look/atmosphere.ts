/**
 * Atmosphere profiles — participating media per condition (haze, dust, smoke, steam, aerial perspective, light
 * shafts). One definition, two implementations (docs/ATMOSPHERE.md):
 *   Three.js  exponential fog (FogExp2) for extinction and aerial perspective, deterministic particle fields for dust,
 *             steam and smoke, and additive light-shaft cones on the rig's spot lights (a screen-space fake);
 *   Cycles    a Principled Volume matched to the same fog transmittance at the subject distance (render_contract.py
 *             FOG_MATCH_DISTANCE), with the profile's scattering anisotropy: shafts and glows come from real
 *             in-scattering. Particles are not exported (glTF has no point sprites): the volume stands in for them.
 */
import type { ComponentMeta } from './manifest.js';

/**
 * Distance (m) at which the Cycles volume is matched to the FogExp2 transmittance: σ = density² · this. Mirrored in
 * src/engines/cycles/blender/render_contract.py (FOG_MATCH_DISTANCE; tests/inscatter.test.ts checks they agree) and
 * used by the Three.js in-scattering pass (runtime/inscatter.ts).
 */
export const FOG_MATCH_DISTANCE = 6;

export interface ParticleLayer {
  mode: 'dust' | 'snow' | 'rain';
  count: number;
  /** half extents (m) of the box around the subject */
  box: [number, number, number];
  size: number;
  opacity: number;
  color: string;
}

export interface AtmosphereProfile extends ComponentMeta {
  kind: 'atmosphere';
  /** FogExp2 density (1/m) and colour (sRGB hex); null = keep the set's own fog. */
  fog: { density: number; color: string } | null;
  /** Cycles volume: Henyey-Greenstein anisotropy (0 isotropic … 0.9 forward glow) and density × the matched fog. */
  volume: { anisotropy: number; densityScale: number };
  particles: ParticleLayer[];
  /** Additive light-shaft cones on rig spot lights in Three.js (Cycles makes shafts from the volume). */
  shafts: number;
  /**
   * Three.js screen-space single scattering (runtime/inscatter.ts) at this strength (1 = the physical estimate with
   * the volume's parameters); absent = none (every 1.0.0 profile).
   */
  inscatter?: number;
}

const meta = (id: string, description: string, notes: string) =>
  ({ id, version: '1.0.0', kind: 'atmosphere', description, dependencies: [] as string[], renderers: { threejs: 'approximate', cycles: 'native' }, notes, status: 'experimental' }) as const;

const PARTICLES_NOTE = 'Particles are Three.js only (not exported); Cycles shows the medium as volume scattering.';

export const ATMOSPHERE_PROFILES: AtmosphereProfile[] = [
  {
    ...meta('clear', 'Clear air: no fog, no particles (material and lighting tests).', 'Identical: no medium in either.'),
    fog: { density: 0, color: '#000000' },
    volume: { anisotropy: 0, densityScale: 0 },
    particles: [],
    shafts: 0,
  },
  {
    ...meta('lab-haze', 'Faint laboratory haze: softens distance, lifts the blacks a little.', PARTICLES_NOTE),
    fog: { density: 0.025, color: '#11161a' },
    volume: { anisotropy: 0.35, densityScale: 1 },
    particles: [{ mode: 'dust', count: 260, box: [2.5, 1.6, 2.5], size: 0.018, opacity: 0.35, color: '#d8d4c8' }],
    shafts: 0,
  },
  {
    ...meta('industrial-dust', 'Dusty industrial air: visible floating dust, warm haze.', PARTICLES_NOTE),
    fog: { density: 0.04, color: '#1b1712' },
    volume: { anisotropy: 0.5, densityScale: 1.2 },
    particles: [{ mode: 'dust', count: 900, box: [3, 2, 3], size: 0.022, opacity: 0.55, color: '#e8d3a8' }],
    shafts: 0.35,
  },
  {
    ...meta('smoke', 'Thin smoke after a fire or discharge: grey, dense, low contrast at distance.', PARTICLES_NOTE),
    fog: { density: 0.075, color: '#24262a' },
    volume: { anisotropy: 0.2, densityScale: 1 },
    particles: [{ mode: 'dust', count: 500, box: [3, 2, 3], size: 0.09, opacity: 0.12, color: '#9a9ca0' }],
    shafts: 0.2,
  },
  {
    ...meta('steam', 'Steam in a service space: bright, soft, forward-scattering.', PARTICLES_NOTE),
    fog: { density: 0.06, color: '#2a3034' },
    volume: { anisotropy: 0.7, densityScale: 1 },
    particles: [{ mode: 'dust', count: 420, box: [2, 1.8, 2], size: 0.12, opacity: 0.1, color: '#f0f4f6' }],
    shafts: 0.25,
  },
  {
    ...meta('exterior-perspective', 'Aerial perspective outdoors: distance fades to a cool sky colour.', 'Fog colour stands for sky in-scatter in Three.js; Cycles scatters the world light.'),
    fog: { density: 0.012, color: '#7f93a6' },
    volume: { anisotropy: 0.6, densityScale: 0.6 },
    particles: [],
    shafts: 0,
  },
  {
    ...meta(
      'volumetric-shafts',
      'Dark room with strong forward-scattering haze: spot lights draw visible beams.',
      'Three.js shafts are additive cones (no occlusion inside the beam); Cycles beams are real and shadowed.',
    ),
    fog: { density: 0.035, color: '#07090b' },
    volume: { anisotropy: 0.75, densityScale: 1.6 },
    particles: [{ mode: 'dust', count: 600, box: [2.5, 2, 2.5], size: 0.016, opacity: 0.5, color: '#e6e2d6' }],
    shafts: 0.6,
  },
];
