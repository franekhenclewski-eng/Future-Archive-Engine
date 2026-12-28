/**
 * The look library (version LOOK_LIBRARY_VERSION): registries of versioned rendering components and look presets
 * that bundle them, plus the resolution of a spec's `look` selection into the components a shot uses.
 * docs/LOOK_LIBRARY.md describes the architecture; docs/RENDERER_COMPATIBILITY.md the per-renderer support.
 */
import { hashOf } from '../canonical.js';
import { Registry, parseRef, refOf, type ComponentMeta } from './manifest.js';
import { artifactFingerprint, artifactKey, type ArtifactRecord, type Domain } from '../generation/artifact.js';
import { LIGHTING_RIGS, type LightingRig, type RigLight } from './lighting.js';
import { resolveAmbientOcclusion } from './occlusion.js';
import { MATERIAL_PRESETS, type PbrPreset } from './materials.js';
import { ATMOSPHERE_PROFILES, type AtmosphereProfile } from './atmosphere.js';
import { CAMERA_PROFILES, type CameraProfile } from './camera.js';
import { GRADE_PROFILES, type GradeProfile } from './grade.js';
import { FALLOFF_MODELS, type FalloffModel } from './falloff.js';
import { BLOOM_CLAMPS, type BloomClamp } from './bloom-clamp.js';
import { rigOutsideRoom, type StagedShot } from './rooms.js';

export * from './manifest.js';
export * from './color.js';
export * from './lighting.js';
export * from './materials.js';
export * from './atmosphere.js';
export * from './camera.js';
export * from './grade.js';
export * from './occlusion.js';
export * from './falloff.js';
export * from './bloom-clamp.js';
export * from './rooms.js';

export const LOOK_LIBRARY_VERSION = '1.2.0';

/** A look preset: one lighting rig, atmosphere, camera and grade that belong together. */
export interface LookPreset extends ComponentMeta {
  kind: 'look';
  lighting: string;
  atmosphere: string;
  camera: string;
  grade: string;
}

const look = (id: string, description: string, lighting: string, atmosphere: string, camera: string, grade: string): LookPreset => ({
  id,
  version: '1.0.0',
  kind: 'look',
  description,
  dependencies: [lighting, atmosphere, camera, grade],
  renderers: { threejs: 'approximate', cycles: 'native' },
  notes: 'Union of its parts (see each component).',
  status: 'experimental',
  lighting,
  atmosphere,
  camera,
  grade,
});

export const LOOK_PRESETS: LookPreset[] = [
  look('lab-clean', 'Laboratory, clean cinematic: soft overhead key, light haze, neutral AgX grade.', 'laboratory@1.0.0', 'lab-haze@1.0.0', 'documentary-s35@1.0.0', 'cinematic-neutral@1.0.0'),
  look('industrial-dust', 'Industrial bay at night: sodium key, floating dust, teal-amber grade.', 'industrial@1.0.0', 'industrial-dust@1.0.0', 'cinema-ff-prime@1.0.0', 'teal-amber@1.0.0'),
  look('emergency-alert', 'Emergency: red key, smoke, bleach-bypass contrast.', 'emergency@1.0.0', 'smoke@1.0.0', 'documentary-s35@1.0.0', 'bleach-bypass@1.0.0'),
  look('cold-scifi', 'Cold science fiction: blue-white key, ice rim, cold grade.', 'cold-scifi@1.0.0', 'lab-haze@1.0.0', 'cinema-ff-prime@1.0.0', 'cold-scifi@1.0.0'),
  look('warm-interior', 'Warm interior: tungsten practical key, warm grade.', 'warm-interior@1.0.0', 'clear@1.0.0', 'cinema-ff-prime@1.0.0', 'warm-interior@1.0.0'),
  look('noir-contrast', 'High-contrast noir: one hard key, bleach bypass.', 'high-contrast@1.0.0', 'clear@1.0.0', 'vintage-anamorphic-look@1.0.0', 'bleach-bypass@1.0.0'),
  look('low-key-mystery', 'Low key: side key and rim in a dark room, light shafts.', 'low-key@1.0.0', 'volumetric-shafts@1.0.0', 'cinema-ff-prime@1.0.0', 'teal-amber@1.0.0'),
  look('exterior-day', 'Exterior: low sun, sky fill, aerial perspective.', 'exterior@1.0.0', 'exterior-perspective@1.0.0', 'documentary-s35@1.0.0', 'cinematic-neutral@1.0.0'),
  look('rim-silhouette', 'Backlit silhouette: two rims, steam.', 'backlight-rim@1.0.0', 'steam@1.0.0', 'cinema-ff-prime@1.0.0', 'cold-scifi@1.0.0'),
  look('practical-glow', 'Motivated practicals: desk lamp and screen glow.', 'practicals@1.0.0', 'lab-haze@1.0.0', 'cinema-ff-prime@1.0.0', 'warm-interior@1.0.0'),
  look('measurement', 'Measurement look: Khronos Neutral, clean camera, clear air, no rig (the set lights only).', 'none', 'clear@1.0.0', 'clean-reference@1.0.0', 'neutral-reference@1.0.0'),
].map((l) => (l.lighting === 'none' ? { ...l, lighting: '', dependencies: l.dependencies.filter((d) => d !== 'none') } : l));

/**
 * 1.1.0: every preset whose grade has a calibrated 1.1.0 (bloom model 'excess', grade.ts) points at it; nothing else
 * changes. The 1.0.0 presets stay published unchanged.
 */
for (const l of [...LOOK_PRESETS]) {
  const g11 = l.grade.replace(/@1\.0\.0$/, '@1.1.0');
  if (g11 === l.grade || !GRADE_PROFILES.some((g) => `${g.id}@${g.version}` === g11)) continue;
  LOOK_PRESETS.push({
    ...l,
    version: '1.1.0',
    description: `${l.description} 1.1.0: calibrated bloom (grade ${g11}).`,
    dependencies: l.dependencies.map((d) => (d === l.grade ? g11 : d)),
    grade: g11,
  });
}

/**
 * 1.1.0: the rigs whose 1.0.0 put a light outside the rooms of the library (rooms.ts) for a subject in the middle of
 * the lowest and narrowest one, the 3 m high and 3.2 m wide corridor, seen along it: those lights stand nearer. The
 * illuminance at the aim point is the same by construction; the cone is wider and the source smaller in proportion, so
 * the lit circle at the subject and the softness of the shadow stay. What changes is the falloff (a nearer light favours
 * the head over the feet and the figure over the room) and, for two keys, the elevation. 1.0.0 stays published
 * unchanged. The rims of backlight-rim are the exception: they stood inside the corridor, but 2.2 m to the side of a
 * figure seen from an angle, so a figure 1.4 m from a wall lost one in Cycles (testbed-cinematic-reference S08).
 * They are here and not in lighting.ts because that file is part of the browser runtime, whose bundle hash is in the key
 * of every Three.js shot: a new rig must not render every film again.
 */
const NEARER_RIGS: Array<{ id: string; why: string; lights: Record<number, Partial<RigLight>> }> = [
  {
    id: 'laboratory',
    why: 'key and rim below a 3 m ceiling (key 3.19 → 2.81 m, rim 3.07 → 2.78 m).',
    lights: { 0: { distance: 1.9, angle: 52, radius: 0.24 }, 2: { distance: 2.5, angle: 29, radius: 0.07 } },
  },
  { id: 'industrial', why: 'key below the ceiling (4.74 → 2.81 m).', lights: { 0: { elevation: 50, distance: 1.9, angle: 53, radius: 0.02 } } },
  { id: 'emergency', why: 'key below the ceiling (4.17 → 2.74 m); above it, Cycles never lit the figure red.', lights: { 0: { elevation: 60, distance: 1.6, angle: 58, radius: 0.03 } } },
  { id: 'warm-interior', why: 'rim below a 3 m ceiling (3.28 → 2.76 m).', lights: { 2: { distance: 2.2, angle: 32, radius: 0.06 } } },
  {
    id: 'high-contrast',
    why: 'key below a 3 m ceiling and inside a 3.2 m wide room (3.36 → 2.38 m high, 2.77 → 1.42 m to the side).',
    lights: { 0: { distance: 1.8, angle: 46, radius: 0.01 } },
  },
  { id: 'low-key', why: 'key inside a 3.2 m wide room (2.34 → 1.40 m to the side); outside, Cycles never lit the figure with it.', lights: { 0: { distance: 1.5, angle: 44, radius: 0.036 } } },
  {
    id: 'backlight-rim',
    why: 'rims 1.5 instead of 2.6 m from the subject, for a figure near a wall.',
    lights: { 0: { distance: 1.7, angle: 35.5, radius: 0.028 }, 1: { distance: 1.7, angle: 35.5, radius: 0.028 } },
  },
];
for (const { id, why, lights } of NEARER_RIGS) {
  const old = LIGHTING_RIGS.find((r) => r.id === id && r.version === '1.0.0')!;
  LIGHTING_RIGS.push({ ...old, version: '1.1.0', description: `${old.description} 1.1.0: ${why}`, lights: old.lights.map((l, i) => ({ ...l, ...lights[i] })) });
}

/**
 * 1.2.0: every preset whose rig has a 1.1.0 (its lights inside every room of the library) is its 1.1.0 pointing at
 * that rig; nothing else changes. 1.0.0 and 1.1.0 stay published unchanged.
 */
for (const l of LOOK_PRESETS.filter((p) => p.version === '1.1.0')) {
  const r11 = l.lighting.replace(/@1\.0\.0$/, '@1.1.0');
  if (r11 === l.lighting || !LIGHTING_RIGS.some((r) => refOf(r) === r11)) continue;
  LOOK_PRESETS.push({
    ...l,
    version: '1.2.0',
    description: `${l.description} 1.2.0: rig lights inside the room (rig ${r11}).`,
    dependencies: l.dependencies.map((d) => (d === l.lighting ? r11 : d)),
    lighting: r11,
  });
}

export const lighting = new Registry<LightingRig>('lighting');
export const materials = new Registry<PbrPreset>('material');
export const atmospheres = new Registry<AtmosphereProfile>('atmosphere');
export const cameras = new Registry<CameraProfile>('camera');
export const grades = new Registry<GradeProfile>('grade');
export const falloffs = new Registry<FalloffModel>('falloff');
export const bloomClamps = new Registry<BloomClamp>('bloom-clamp');
export const looks = new Registry<LookPreset>('look');
LIGHTING_RIGS.forEach((c) => lighting.add(c));
MATERIAL_PRESETS.forEach((c) => materials.add(c));
ATMOSPHERE_PROFILES.forEach((c) => atmospheres.add(c));
CAMERA_PROFILES.forEach((c) => cameras.add(c));
GRADE_PROFILES.forEach((c) => grades.add(c));
FALLOFF_MODELS.forEach((c) => falloffs.add(c));
BLOOM_CLAMPS.forEach((c) => bloomClamps.add(c));
LOOK_PRESETS.forEach((c) => looks.add(c));

/**
 * glass-visor 1.1.0: a thin sheet the face is seen and lit through. 1.0.0 stays published unchanged; it is drawn as a
 * solid, and a path tracer lets no lamp light through refractive glass, so a face behind such a visor is dark
 * (docs/character-detail/VISUAL_VALIDATION.md F14). 6 % a surface: what polycarbonate (n 1.58) reflects, 5 %, and a faint
 * film. It is here and not in materials.ts because that list is part of the browser runtime, whose bundle hash is in the
 * key of every Three.js shot: a new preset must not render every film again.
 */
materials.add({
  id: 'glass-visor',
  version: '1.1.0',
  kind: 'material',
  description: 'Helmet visor as a thin sheet: see-through polycarbonate with a faint gold film; the face behind it is seen and lit.',
  dependencies: [],
  renderers: { threejs: 'native', cycles: 'native' },
  notes: 'A sheet without refraction in both renderers; its reflection does not grow towards grazing angles.',
  status: 'experimental',
  family: 'glass',
  base: '#ead09a',
  metalness: 1,
  roughness: 0.05,
  alpha: 'blend',
  opacity: 0.06,
  detail: { pattern: 'none', scale: 1, normal: 0 },
});

export const REGISTRIES = { lighting, material: materials, atmosphere: atmospheres, camera: cameras, grade: grades, falloff: falloffs, bloomClamp: bloomClamps, look: looks } as const;

export function allComponents(): ComponentMeta[] {
  return Object.values(REGISTRIES).flatMap((r) => r.all() as ComponentMeta[]);
}

/** Find any component by reference. */
export function findComponent(ref: string): ComponentMeta | undefined {
  for (const r of Object.values(REGISTRIES)) {
    const c = (r as Registry<ComponentMeta>).get(ref);
    if (c) return c;
  }
  return undefined;
}

/** Content hash of a component (snapshot test: a published id@version never changes): sortedJson of core/canonical.ts, 16 hex. */
export function componentHash(c: ComponentMeta): string {
  return hashOf('sorted', c, 16);
}

/** Artefact domain of each kind of look component (docs/ARTIFACT_INDEX.md: non-character records). */
export const LOOK_ARTIFACT_DOMAIN: Record<ComponentMeta['kind'], Domain> = {
  lighting: 'lighting',
  material: 'material',
  atmosphere: 'effect',
  camera: 'camera',
  grade: 'post',
  falloff: 'lighting',
  'bloom-clamp': 'post',
  look: 'post',
};

/**
 * A published look component as an artefact record: authored, immutable (its content hash is its input), depending
 * on the components it names. Something built with a preset (a dressed character's surfaces) lists this key, so a new
 * preset version shows up as a superseded dependency in the artefact index instead of a silent change.
 */
export function lookArtifact(ref: string): ArtifactRecord {
  const c = findComponent(ref);
  if (!c) throw new Error(`unknown look component ${ref}`);
  const deps = c.dependencies.filter(Boolean).map((d) => lookArtifact(d));
  const fp = Object.fromEntries(deps.map((d) => [artifactKey(d), d.fingerprint]));
  const r: Omit<ArtifactRecord, 'fingerprint'> = {
    domain: LOOK_ARTIFACT_DOMAIN[c.kind],
    id: c.id,
    version: c.version,
    generator: { id: `look-library/${c.kind}`, version: c.version },
    inputs: { content: componentHash(c) },
    dependencies: deps.map((d) => artifactKey(d)),
    provenance: { origin: 'authored', assets: [] },
    values: [],
    gates: [{ id: 'snapshot', verdict: 'pass', detail: 'published versions are immutable (tests/look.test.ts)' }],
    lifecycle: c.status === 'stable' ? 'approved' : 'registered',
  };
  return { ...r, fingerprint: artifactFingerprint(r, (k) => fp[k] ?? 'missing') };
}

/** What a spec may write in `look` (production level and shot level; the shot's fields win). */
export interface LookSelection {
  preset?: string;
  lighting?: string;
  atmosphere?: string;
  camera?: string;
  grade?: string;
  /** Point the rig lights are placed around (anchor or coordinates); default: the first character, else the camera target. */
  subject?: string | [number, number, number];
  /** Three.js ambient occlusion in place of the rig's threejsOcclusion: a number in (0, 1] or "set@<version>" (occlusion.ts). */
  ambientOcclusion?: number | string;
  /** "unoccluded": the probe cap applies before the Three.js ambient occlusion factor (runtime/probe.ts). */
  probeCap?: 'unoccluded';
  /** Light falloff model of the set lights (falloff.ts), `id@version`; absent = as authored. Not part of a preset. */
  falloff?: string;
  /** Bloom input clamp (bloom-clamp.ts), `id@version`; absent = no clamp. Three.js only. Not part of a preset. */
  bloomClamp?: string;
  /** Three.js in-scattering strength for the shot, replacing the atmosphere profile's (decision D4). Needs an atmosphere. */
  inscatter?: number;
}

/** The components one shot uses, fully resolved (what the runtime payload and the scene contract carry). */
export interface ResolvedLook {
  refs: { preset?: string; lighting?: string; atmosphere?: string; camera?: string; grade?: string; falloff?: string; bloomClamp?: string };
  lighting?: LightingRig;
  atmosphere?: AtmosphereProfile;
  camera?: CameraProfile;
  grade?: GradeProfile;
  /** the set-light falloff model when the spec names one (falloff.ts) */
  falloff?: FalloffModel;
  /** the bloom input clamp when the spec names one (bloom-clamp.ts) */
  bloomClamp?: BloomClamp;
  subject?: string | [number, number, number];
  /** where the rig's ambient occlusion factor came from when the spec overrides it */
  ambientOcclusion?: { value: number; source: string };
  /** the probe cap mode when the spec opts in (runtime/probe.ts); absent = the legacy cap */
  probeCap?: 'unoccluded';
  /** the shot's in-scattering strength when the spec sets one (replaces atmosphere.inscatter) */
  inscatter?: number;
}

/**
 * Merge production and shot selections and resolve every reference. Throws on an unknown reference, and on an
 * `ambientOcclusion` without a lighting rig or naming a table with no value for `environment` (the shot's template).
 */
export function resolveLook(production?: LookSelection, shot?: LookSelection, environment?: string): ResolvedLook | undefined {
  if (!production && !shot) return undefined;
  const sel: LookSelection = { ...production, ...shot };
  if (shot?.preset && production) {
    // a shot preset replaces the production's parts unless the shot names them itself
    for (const k of ['lighting', 'atmosphere', 'camera', 'grade'] as const) if (!shot[k]) delete sel[k];
  }
  const preset = sel.preset ? looks.require(sel.preset) : undefined;
  const pick = (k: 'lighting' | 'atmosphere' | 'camera' | 'grade') => sel[k] ?? (preset?.[k] || undefined);
  const refs = { preset: sel.preset, lighting: pick('lighting'), atmosphere: pick('atmosphere'), camera: pick('camera'), grade: pick('grade'), falloff: sel.falloff, bloomClamp: sel.bloomClamp };
  let rig = refs.lighting ? lighting.require(refs.lighting) : undefined;
  let occlusion: ResolvedLook['ambientOcclusion'];
  if (sel.ambientOcclusion !== undefined) {
    if (!rig) throw new Error('look.ambientOcclusion needs a lighting rig (look.lighting or a preset with one)');
    occlusion = resolveAmbientOcclusion(sel.ambientOcclusion, environment);
    rig = { ...rig, ambient: { ...rig.ambient, threejsOcclusion: occlusion.value } };
  }
  if (sel.probeCap && !rig) throw new Error('look.probeCap needs a lighting rig (look.lighting or a preset with one)');
  if (sel.inscatter !== undefined && !refs.atmosphere) throw new Error('look.inscatter needs an atmosphere profile (look.atmosphere or a preset with one)');
  return {
    refs: Object.fromEntries(Object.entries(refs).filter(([, v]) => v)) as ResolvedLook['refs'],
    ...(rig ? { lighting: rig } : {}),
    ...(occlusion ? { ambientOcclusion: occlusion } : {}),
    ...(sel.probeCap ? { probeCap: sel.probeCap } : {}),
    ...(sel.inscatter !== undefined ? { inscatter: sel.inscatter } : {}),
    ...(refs.atmosphere ? { atmosphere: atmospheres.require(refs.atmosphere) } : {}),
    ...(refs.camera ? { camera: cameras.require(refs.camera) } : {}),
    ...(refs.grade ? { grade: grades.require(refs.grade) } : {}),
    ...(refs.falloff ? { falloff: falloffs.require(refs.falloff) } : {}),
    ...(refs.bloomClamp ? { bloomClamp: bloomClamps.require(refs.bloomClamp) } : {}),
    ...(sel.subject !== undefined ? { subject: sel.subject } : {}),
  };
}

/** Validator messages for a look selection (errors block; warnings inform). */
export function lookIssues(projectId: string, production?: LookSelection, shots: Array<{ id: string; look?: LookSelection } & StagedShot> = []): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const archive = /^archive-\d+/.test(projectId);
  const check = (where: string, sel?: LookSelection, base?: LookSelection) => {
    if (!sel) return;
    for (const [k, v] of Object.entries(sel)) {
      if (k === 'subject' || k === 'ambientOcclusion' || k === 'probeCap' || typeof v !== 'string') continue;
      try {
        parseRef(v);
      } catch (e) {
        errors.push(`${where}: look.${k}: ${(e as Error).message}`);
        continue;
      }
      const reg = REGISTRIES[(k === 'preset' ? 'look' : k) as keyof typeof REGISTRIES] as Registry<ComponentMeta> | undefined;
      const c = reg?.get(v);
      if (!c) {
        const same =
          reg
            ?.all()
            .filter((x) => x.id === parseRef(v).id)
            .map(refOf) ?? [];
        errors.push(`${where}: look.${k} "${v}" is not in the look library${same.length ? ` (versions: ${same.join(', ')})` : ''}`);
      }
    }
    let resolved: ResolvedLook | undefined;
    // the occlusion override is checked per shot below (it depends on the shot's environment)
    const strip = (l?: LookSelection) => (l ? Object.fromEntries(Object.entries(l).filter(([k]) => k !== 'ambientOcclusion')) : l) as LookSelection | undefined;
    try {
      resolved = resolveLook(strip(base), strip(sel));
    } catch {
      return;
    }
    const parts = [resolved?.lighting, resolved?.atmosphere, resolved?.camera, resolved?.grade, resolved?.falloff, resolved?.bloomClamp].filter(Boolean) as ComponentMeta[];
    const experimental = parts.filter((p) => p.status === 'experimental').map(refOf);
    if (experimental.length && archive) errors.push(`${where}: experimental look components are not allowed in ARCHIVE productions: ${experimental.join(', ')}`);
    else if (experimental.length) warnings.push(`${where}: uses experimental look components ${experimental.join(', ')}`);
  };
  check('production', production);
  for (const s of shots) check(`shot ${s.id}`, s.look, production);
  // a shadow-casting rig light outside the set's room: Cycles blocks it, Three.js does not (rooms.ts)
  for (const s of shots) {
    let look: ResolvedLook | undefined;
    try {
      look = resolveLook(production, s.look, s.environment?.template);
    } catch {
      continue; // an unknown reference, reported above
    }
    const out = look?.lighting ? rigOutsideRoom(look.lighting, look.subject, s) : [];
    if (out.length)
      warnings.push(
        `shot ${s.id}: ${refOf(look!.lighting!)} puts ${out.map((o) => `its ${o.role} light ${o.by.toFixed(2)} m ${o.side}`).join(' and ')} of ${s.environment!.template}: Cycles blocks it, Three.js does not (use a newer version of the rig, or move the subject or the camera)`,
      );
  }
  // per-shot in-scattering (D4): experimental, validated against Cycles per shot
  if (production?.inscatter !== undefined) errors.push('production: look.inscatter is a per-shot choice (decision D4); set it on the shots that need it');
  for (const s of shots) {
    if (s.look?.inscatter === undefined) continue;
    if (archive) errors.push(`shot ${s.id}: look.inscatter is experimental, not allowed in ARCHIVE productions`);
    else warnings.push(`shot ${s.id}: look.inscatter ${s.look.inscatter} is experimental: check it against Cycles (lookref --inscatter=${s.look.inscatter}) and record the check (docs/ATMOSPHERE.md)`);
  }
  for (const s of shots) {
    if ({ ...production, ...s.look }.ambientOcclusion === undefined) continue;
    try {
      resolveLook(production, s.look, s.environment?.template);
      if (archive) errors.push(`shot ${s.id}: look.ambientOcclusion is an experimental calibration, not allowed in ARCHIVE productions`);
    } catch (e) {
      errors.push(`shot ${s.id}: ${(e as Error).message}`);
    }
  }
  for (const s of shots) {
    if ({ ...production, ...s.look }.probeCap === undefined) continue;
    if (archive) errors.push(`shot ${s.id}: look.probeCap changes the Cycles probe light, not allowed in ARCHIVE productions`);
    try {
      resolveLook(production, s.look, s.environment?.template);
    } catch (e) {
      errors.push(`shot ${s.id}: ${(e as Error).message}`);
    }
  }
  return { errors, warnings };
}
