/**
 * Appearance of a generated body (experimental, opt-in; internal Stage 2 Part III, global stage 3;
 * docs/character-system/CLOTHING_FIT_SYSTEM.md): fitted garments, shoes, headwear and hair, skin and eye materials,
 * attachment points — layered over a body that is never changed by them.
 *
 * The catalog holds the CC0 MakeHuman assets pinned in scripts/fetch-makehuman.sh (`--appearance`), each with its
 * layer and licence. A request names a body that was already generated and judged (its geometry hash), the items and
 * the materials; src/engines/character/generation/blender/appearance_gen.py executes it and measures the result, and
 * `appearanceChecks` judges it. Nothing here is used by a production: the spec has no field that selects an item, and
 * ARCHIVE 001–003 keep their sealed suits.
 *
 * Every number that is not measured says where it comes from (PhysicalValue): the skin's scattering radii are published
 * measurements; the layer clearances and the tolerances are estimates, to be revised from the measured results.
 */
import { hash16, type PhysicalValue } from '../../../core/generation/artifact.js';
import { materials as lookMaterials } from '../../../core/look/index.js';
import { surfaceAssignment, SURFACES_VERSION, type SurfaceAssignment, type SurfaceClass } from './surfaces.js';

export const APPEARANCE_SCHEMA = '0.1.0';
/**
 * 0.4.1: equipment parts carry a UV layer (box projection), so they can be textured (Part IV fix).
 * 0.5.0: the presentation pose is the P0 of generator 1.5.0, upper arms turned out 6° (decision D1).
 * 0.5.1: an equipment part's shape, socket and size are in the geometry layer of the fingerprint (appearanceLayers);
 * they were in neither layer. What is built is the same.
 */
export const APPEARANCE_VERSION = '0.5.1';

/** From the skin outwards. Hair is placed before headwear; a hat (shell) sits on the hair. */
export const LAYERS = ['base', 'mid', 'outer', 'shell'] as const;
export type Layer = (typeof LAYERS)[number];
export type ItemKind = 'garment' | 'shoes' | 'headwear' | 'hair';

export interface CatalogItem {
  id: string;
  kind: ItemKind;
  layer: Layer;
  /** MakeHuman z_depth, its draw order: lower is nearer the skin. Items are placed in this order first (shoes 5 under
   * trousers 50), then by `layer`. */
  zDepth: number;
  /** under assets/cache/makehuman/proxies */
  mhclo: string;
  material: { diffuse: string; normal?: string; alpha?: boolean; roughness: number };
  /** body regions the item covers. Two items are fitted against each other only where their regions overlap: a shoe
   * covers `legs` too, because its upper reaches the shin under the trouser hem. */
  covers: string[];
  licence: 'CC0-1.0';
  source: string;
}

const MH = 'MakeHuman 1.x system assets (makehuman-assets, CC0 since September 2020), pinned by sha256 in scripts/fetch-makehuman.sh --appearance';

const item = (
  id: string,
  kind: ItemKind,
  layer: Layer,
  dir: string,
  base: string,
  opts: { normal?: boolean; alpha?: boolean; roughness?: number; covers: string[]; zDepth?: number; tex?: string },
): CatalogItem => ({
  id,
  kind,
  layer,
  zDepth: opts.zDepth ?? 50,
  mhclo: `${dir}/${id}/${id}.mhclo`,
  material: {
    diffuse: `${dir}/${id}/${opts.tex ?? base}_diffuse.png`,
    ...(opts.normal ? { normal: `${dir}/${id}/${opts.tex ?? base}_normal.png` } : {}),
    ...(opts.alpha ? { alpha: true } : {}),
    roughness: opts.roughness ?? 0.8,
  },
  covers: opts.covers,
  licence: 'CC0-1.0',
  source: MH,
});

/**
 * Roughness values are estimates for the look of each fabric (the mhmat files carry a Phong shininess, not a PBR value).
 * Deep-frozen: `catalogItem` hands out these objects themselves, so a caller cannot change the catalogue in place.
 */
export const APPEARANCE_CATALOG: CatalogItem[] = deepFreeze([
  item('female_sportsuit01', 'garment', 'base', 'clothes', 'female_sportsuit01', { normal: true, roughness: 0.6, covers: ['torso', 'arms', 'legs'] }),
  item('female_casualsuit01', 'garment', 'mid', 'clothes', 'female_casualsuit01', { normal: true, covers: ['torso', 'arms', 'legs'] }),
  item('female_elegantsuit01', 'garment', 'mid', 'clothes', 'female_elegantsuit01', { normal: true, roughness: 0.7, covers: ['torso', 'arms', 'legs'] }),
  item('male_casualsuit02', 'garment', 'mid', 'clothes', 'male_casualsuit02', { normal: true, covers: ['torso', 'arms', 'legs'] }),
  item('male_worksuit01', 'garment', 'outer', 'clothes', 'male_worksuit01', { normal: true, roughness: 0.85, covers: ['torso', 'arms', 'legs'] }),
  item('shoes01', 'shoes', 'outer', 'clothes', 'shoes01', { normal: true, roughness: 0.5, covers: ['feet', 'legs'], zDepth: 5 }),
  item('shoes02', 'shoes', 'outer', 'clothes', 'shoes02', { roughness: 0.5, covers: ['feet', 'legs'], zDepth: 5 }),
  item('shoes06', 'shoes', 'outer', 'clothes', 'shoes06', { roughness: 0.5, covers: ['feet', 'legs'], zDepth: 5 }),
  {
    ...item('fedora01', 'headwear', 'shell', 'clothes', 'fedora', { normal: true, roughness: 0.75, covers: ['head'] }),
    material: { diffuse: 'clothes/fedora01/fedora_diffuse.png', normal: 'clothes/fedora01/fedora_normal.png', roughness: 0.75 },
  },
  item('short02', 'hair', 'base', 'hair', 'short02', { normal: true, alpha: true, roughness: 0.45, covers: ['scalp'] }),
  item('bob01', 'hair', 'base', 'hair', 'bob01', { alpha: true, roughness: 0.45, covers: ['scalp'] }),
  item('ponytail01', 'hair', 'base', 'hair', 'ponytail01', { alpha: true, roughness: 0.45, covers: ['scalp'] }),
  item('afro01', 'hair', 'base', 'hair', 'afro01', { alpha: true, roughness: 0.55, covers: ['scalp'], tex: 'afro' }),
  item('long01', 'hair', 'base', 'hair', 'long01', { alpha: true, roughness: 0.45, covers: ['scalp'] }),
  item('braid01', 'hair', 'base', 'hair', 'braid01', { alpha: true, roughness: 0.45, covers: ['scalp'] }),
]);

export const SKINS: Record<string, { diffuse: string; licence: 'CC0-1.0' }> = {
  young_caucasian_male: { diffuse: 'skins/young_caucasian_male/young_lightskinned_male_diffuse.png', licence: 'CC0-1.0' },
  middleage_caucasian_male: { diffuse: 'skins/middleage_caucasian_male/middleage_lightskinned_male_diffuse.png', licence: 'CC0-1.0' },
  middleage_african_female: { diffuse: 'skins/middleage_african_female/middleage_darkskinned_female_diffuse.png', licence: 'CC0-1.0' },
  old_asian_male: { diffuse: 'skins/old_asian_male/old_lightskinned_male_diffuse2.png', licence: 'CC0-1.0' },
  old_caucasian_female: { diffuse: 'skins/old_caucasian_female/old_lightskinned_female_diffuse.png', licence: 'CC0-1.0' },
  young_asian_female: { diffuse: 'skins/young_asian_female/young_lightskinned_female_diffuse3.png', licence: 'CC0-1.0' },
};

export const EYES = ['brown', 'brownlight', 'blue', 'green'] as const;
export type EyeColour = (typeof EYES)[number];

/**
 * Skin scattering. Radii: mean free paths of Jensen et al. 2001 ("A Practical Model for Subsurface Light Transport",
 * table 1, skin1: 3.67, 1.37, 0.68 mm for R, G, B), the common source of Cycles' skin presets. IOR 1.4: the refractive
 * index of the epidermis (Tuchin, "Tissue Optics", ~1.40–1.44). Weight and roughness are look estimates.
 */
export const SKIN_OPTICS: PhysicalValue[] = [
  { name: 'subsurfaceRadiusR', value: 3.67, unit: 'mm', source: 'literature', basis: 'Jensen et al. 2001, table 1, skin1 mean free path (red)' },
  { name: 'subsurfaceRadiusG', value: 1.37, unit: 'mm', source: 'literature', basis: 'Jensen et al. 2001, table 1, skin1 mean free path (green)' },
  { name: 'subsurfaceRadiusB', value: 0.68, unit: 'mm', source: 'literature', basis: 'Jensen et al. 2001, table 1, skin1 mean free path (blue)' },
  { name: 'ior', value: 1.4, unit: '1', source: 'literature', basis: 'Tuchin, Tissue Optics: epidermis refractive index 1.40–1.44 (lower bound)' },
  { name: 'subsurfaceWeight', value: 1, unit: '1', source: 'estimate', basis: 'full subsurface: the albedo comes from the texture; to be reviewed on renders' },
  { name: 'roughness', value: 0.5, unit: '1', source: 'estimate', basis: 'typical skin roughness in PBR practice (0.4–0.6); to be reviewed on renders' },
];

/**
 * Minimum gap a layer keeps to what lies under it (metres). Estimates from fabric thickness: a knit base layer ~1 mm, a
 * shirt or trousers ~1–2 mm with drape, a work suit ~2–3 mm, a hat brim over hair more. They decide where the resolver
 * pushes vertices out, so they are reported with every result.
 */
export const LAYER_CLEARANCE: Record<Layer | 'hair', PhysicalValue> = {
  base: { name: 'clearanceBase', value: 0.0015, unit: 'm', source: 'estimate', basis: 'knit fabric ~1 mm thick plus 0.5 mm margin' },
  mid: { name: 'clearanceMid', value: 0.003, unit: 'm', source: 'estimate', basis: 'woven shirt/trousers ~1-2 mm plus margin' },
  outer: { name: 'clearanceOuter', value: 0.004, unit: 'm', source: 'estimate', basis: 'work suit/jacket ~2-3 mm plus margin' },
  shell: { name: 'clearanceShell', value: 0.005, unit: 'm', source: 'estimate', basis: 'hat band over hair; stiff shell' },
  hair: { name: 'clearanceHair', value: 0.001, unit: 'm', source: 'estimate', basis: 'hair cards rest on the scalp' },
};

/**
 * Acceptance of a dressed result. New gates (no earlier values exist); estimates, to be revised from measured results.
 * They never change what is accepted for a body: the body's own gates (C1, C4, C10) are judged before dressing.
 */
export const APPEARANCE_TOLERANCE = {
  /** after layer resolution, no vertex of an item may lie inside what is under it */
  insideAfterResolve: 0,
  /** skin poking through a garment it is covered by, as a fraction of the covered skin, per pose */
  pokeThroughFraction: 0.02,
  /** a skin vertex this far outside the garment counts as poking through (m) */
  pokeTolerance: 0.002,
  /**
   * a skin (or inner-layer) vertex is covered by a garment only if it lies on the normal of a garment point: its
   * offset along the garment surface from the nearest point is at most this (m). Beside a hem or an opening the
   * nearest point is on the edge and the offset is sideways: that skin is next to the garment, not under it.
   */
  coverLateral: 0.002,
  /** an inner layer showing through the layer over it, as a fraction of the inner vertices it covers, per pose */
  layerPokeThroughFraction: 0.02,
  /** scalp vertices with hair above them, for a hair item */
  hairCoverage: 0.6,
  /** hair vertices inside the head by more than 2 mm in any pose, as a fraction of the hair */
  hairClippingFraction: 0.01,
} as const;

/**
 * Opt-in corrections of the MakeHuman head proxies (eyes, lids, teeth, tongue), of the face skin's weights (lid lining,
 * brows, mouth pocket) and of the hair's jaw weights, measured with the character-detail checks
 * (docs/character-system/HEAD_AND_FACE_GENERATION.md, "Face, eye and oral corrections").
 * Off by default: a spec without `corrections` builds the request, the hash, the fingerprints and the files it built
 * before this profile existed. A profile is versioned: its parameters never change under the same name once released.
 * face-eye-oral@1.0.0 was never released (no project used it) and is replaced by 1.1.0 (review round C). 1.2.0 (round H)
 * puts the lashes on the skin's weights and changes the down-gaze lid follow, for side close-ups; 1.1.0 is kept as it
 * was. 1.3.0 (round I) is 1.2.0 with the eye-socket lining coloured from the character's own skin (`socketSkin`).
 * 1.4.0 (round M) is 1.3.0 with the nasal socket lining pulled toward the eyeball (`socketPull`), gated by the gaze sweep.
 */
export const FACE_CORRECTION_PROFILES = ['face-eye-oral@1.1.0', 'face-eye-oral@1.2.0', 'face-eye-oral@1.3.0', 'face-eye-oral@1.4.0'] as const;
export type FaceCorrectionProfile = (typeof FACE_CORRECTION_PROFILES)[number];

/** What appearance_gen.py applies for a profile (part of the request, so a change of a value is a new request). */
export interface FaceCorrectionParams {
  profile: FaceCorrectionProfile;
  /** the range the eyeball sphere radius must stay in (mm, EYE_LIMITS.eyeballRadius) */
  eyeballRadiusMm: [number, number];
  /** eyeball sphere radius (mm, clamped to eyeballRadiusMm) reached by scaling each eye about its eye bone head (the gaze pivot) */
  eyeballTargetMm: number;
  /**
   * the outer (transparent) eye shell's band more than `bandDeg` off the gaze (blended in over `blendDeg`) pulled onto
   * the eyeball sphere + `gapMm` where it lies farther out: no gap at the lid corners around the smaller eye
   */
  outerShell: { gapMm: number; bandDeg: number; blendDeg: number };
  /** each eye's vertices weighted 100 % to its eye bone (the MakeHuman blend left them 0.1–0.2 mm off the bone) */
  eyesRigid: boolean;
  /**
   * skin inside the outer eye shell pushed out to `clearanceMm` outside it in every eye pose of the sweep (neutral, then
   * yaw alone to ±`yawDeg` and pitch alone to ±`pitchDeg` in `stepDeg` steps, the rig posed with the lid follow); the
   * skin (and lashes) within `falloffMm` follow smoothly
   */
  lidLining: { clearanceMm: number; falloffMm: number; sweep: { yawDeg: number; pitchDeg: number; stepDeg: number } };
  /**
   * the upper (orbicularis03) and lower (orbicularis04) lid bones follow these fractions of the eye's pitch, for up-
   * and down-gaze separately (Blender drivers; the brows, partly weighted to the upper lid bone, are then kept on the head)
   */
  lidFollow: { upper: { up: number; down: number }; lower: { up: number; down: number } };
  /** the skin under the brows keeps its lid-bone weight only beyond `innerMm`–`outerMm` (smoothstep) from the brows: brows and skin move together */
  browSkin: { innerMm: number; outerMm: number };
  /**
   * lower teeth moved back by `lowerBackMm`, then the upper arch pitched about its incisal edge (posterior up) in
   * `pitchStepDeg` steps until the upper and lower crowns stop intersecting in the bind pose, at most `maxPitchDeg`
   */
  bite: { lowerBackMm: number; pitchStepDeg: number; maxPitchDeg: number };
  /** mouth-pocket skin facing the lower teeth takes jaw weight 1 − smoothstep(`innerMm`, `outerMm`, distance) where it has less */
  mouthPocket: { innerMm: number; outerMm: number };
  /**
   * tongue scaled about the point at `anchor` (fractions of its bounding box, x y z) by `scale`, then by `step` per step
   * until it clears the teeth in the bind pose, at most `maxSteps` steps
   */
  tongue: { anchor: [number, number, number]; scale: [number, number, number]; step: number; maxSteps: number };
  /** hair items lose the weights of the jaw and its child bones (given to the head): hair does not move with the jaw */
  hairJawWeights: 'zero';
  /** the `brown` eye texture recoloured (hue rotated to `hueDeg`, saturation scaled), written next to the result */
  brownEye: { hueDeg: number; saturationScale: number };
  /** the lashes take the hair colour, as the brows do */
  lashesFollowHair: boolean;
  /**
   * (1.2.0) each lash vertex takes the bone weights of the body vertex nearest it: the lashes move with the lid skin
   * they grow from (MakeHuman weights them to the lid bones alone; with the lid follow their tips came out through the
   * skin at the inner end of the upper lid in up-gaze)
   */
  lashSkinWeights?: boolean;
  /**
   * (1.3.0) the eye-socket lining (body faces with every corner within `reachMm` of the outer eye shell's sphere and a
   * normal facing its centre, cos > `facingCos`), which side views see past the eyeball's edge (MakeHuman paints it
   * red), gets a copy of the skin material whose base colour is the median skin texel of the skin around the eye
   * (`sampleMm` from the sphere, facing away from it) darkened by `darken` (linear): the recess reads as shaded skin
   */
  socketSkin?: { reachMm: number; sampleMm: [number, number]; facingCos: number; darken: number };
  /**
   * (1.4.0) the nasal socket lining (socketSkin's selection: within `reachMm` of the outer shell's sphere, normal facing
   * its centre, cos > `facingCos`; weight 1 within `nasalDeg[0]` of the direction toward the midline about the gaze,
   * smoothstep to 0 at `nasalDeg[1]`) moved at rest toward the eyeball's centre until `targetMm` off the eyeball sphere
   * (at most `maxPullMm`). The lid margin (lining vertices on a face that is not lining) and all other skin stay put;
   * the lining blends in over `falloffMm` behind the margin, so the aperture and the inner corner do not move. Gate:
   * over the lid-lining sweep no sample of a moved skin triangle may come nearer either posed eye shell than
   * `clearanceMm` (or than before the pull); failing corners have their pull scaled by `backoff`, at most `rounds`
   * times, then dropped. Aimed at the recess that 65° side views see past the 13 mm eye in the socket made for a
   * 15.4 mm one.
   */
  socketPull?: {
    reachMm: number;
    facingCos: number;
    nasalDeg: [number, number];
    targetMm: number;
    maxPullMm: number;
    falloffMm: number;
    clearanceMm: number;
    backoff: number;
    rounds: number;
  };
}

/** Freeze an object and everything in it (the profile table is shared: a caller must not change a profile in place). */
export function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    for (const v of Object.values(o as Record<string, unknown>)) deepFreeze(v);
    Object.freeze(o);
  }
  return o;
}

/**
 * The profiles. Sources: the eyeball range is EYE_LIMITS.eyeballRadius (character-detail/eyes.ts: adult axial length
 * ≈ 23–25 mm, provisional); the target 13.0 mm sits 0.5 mm inside its upper end (the 1.0.0 target, the end itself,
 * passed only by rounding) and is the largest radius at which the lid corners stay closed with the outer shell hugging
 * the eyeball on all three e2e heads. The lid follow: the upper lid follows vertical gaze about 1:1 (Becker & Fuchs
 * 1988, lid–eye coordination during vertical gaze changes); the rig turns the whole upper-lid region rigidly about the
 * eye centre (fold and lashes with it), so the fractions here are lower — estimates chosen on close-up renders of the
 * e2e heads, as are the lower-lid fractions (it moves less, mostly in down-gaze). The bite: overbite and overjet of
 * about 2 mm are the commonly quoted norms (2–3 mm); lowerBackMm is the move that gives them on the e2e heads with no
 * crown intersecting. The brow and mouth-pocket distances, the lid lining clearance and the tongue start scale are
 * estimates chosen on the e2e heads and are reported with every result; the brown hue is the middle of the
 * provisional brown range of iris.ts (15–45°).
 */
export const FACE_CORRECTIONS: Readonly<Record<FaceCorrectionProfile, Readonly<FaceCorrectionParams>>> = deepFreeze({
  'face-eye-oral@1.1.0': {
    profile: 'face-eye-oral@1.1.0',
    eyeballRadiusMm: [10.5, 13.5],
    eyeballTargetMm: 13,
    outerShell: { gapMm: 0.1, bandDeg: 45, blendDeg: 10 },
    eyesRigid: true,
    lidLining: { clearanceMm: 0.1, falloffMm: 2, sweep: { yawDeg: 25, pitchDeg: 20, stepDeg: 5 } },
    lidFollow: { upper: { up: 0.7, down: 0.6 }, lower: { up: 0.2, down: 0.25 } },
    browSkin: { innerMm: 3, outerMm: 9 },
    bite: { lowerBackMm: 2, pitchStepDeg: 0.5, maxPitchDeg: 8 },
    mouthPocket: { innerMm: 15, outerMm: 35 },
    tongue: { anchor: [0.5, 0.5, 0.6], scale: [0.85, 0.9, 0.7], step: 0.97, maxSteps: 12 },
    hairJawWeights: 'zero',
    brownEye: { hueDeg: 28, saturationScale: 0.72 },
    lashesFollowHair: true,
  },
  // 1.2.0 (round H): 1.1.0 with the lashes on the skin's weights and a down-gaze lid follow that
  // keeps the aperture open in side views (upper lid 0.5, lower lid 0.4 of the eye's down-pitch: the lower lid follows
  // down-gaze more than up-gaze; estimates chosen on 65° side close-ups of e2e-01)
  'face-eye-oral@1.2.0': {
    profile: 'face-eye-oral@1.2.0',
    eyeballRadiusMm: [10.5, 13.5],
    eyeballTargetMm: 13,
    outerShell: { gapMm: 0.1, bandDeg: 45, blendDeg: 10 },
    eyesRigid: true,
    lidLining: { clearanceMm: 0.1, falloffMm: 2, sweep: { yawDeg: 25, pitchDeg: 20, stepDeg: 5 } },
    lidFollow: { upper: { up: 0.7, down: 0.5 }, lower: { up: 0.2, down: 0.4 } },
    browSkin: { innerMm: 3, outerMm: 9 },
    bite: { lowerBackMm: 2, pitchStepDeg: 0.5, maxPitchDeg: 8 },
    mouthPocket: { innerMm: 15, outerMm: 35 },
    tongue: { anchor: [0.5, 0.5, 0.6], scale: [0.85, 0.9, 0.7], step: 0.97, maxSteps: 12 },
    hairJawWeights: 'zero',
    brownEye: { hueDeg: 28, saturationScale: 0.72 },
    lashesFollowHair: true,
    lashSkinWeights: true,
  },
  // 1.3.0 (round I): 1.2.0 with the eye-socket lining on a skin-coloured material slot. The band nasal of the iris in
  // 65° side close-ups is that lining seen past the edge of the 13 mm eyeball (its socket was made for a 15.4 mm one);
  // its texture is red (dark brown on darker skins). Distances and darkening are estimates chosen on e2e-01/e2e-02.
  'face-eye-oral@1.3.0': {
    profile: 'face-eye-oral@1.3.0',
    eyeballRadiusMm: [10.5, 13.5],
    eyeballTargetMm: 13,
    outerShell: { gapMm: 0.1, bandDeg: 45, blendDeg: 10 },
    eyesRigid: true,
    lidLining: { clearanceMm: 0.1, falloffMm: 2, sweep: { yawDeg: 25, pitchDeg: 20, stepDeg: 5 } },
    lidFollow: { upper: { up: 0.7, down: 0.5 }, lower: { up: 0.2, down: 0.4 } },
    browSkin: { innerMm: 3, outerMm: 9 },
    bite: { lowerBackMm: 2, pitchStepDeg: 0.5, maxPitchDeg: 8 },
    mouthPocket: { innerMm: 15, outerMm: 35 },
    tongue: { anchor: [0.5, 0.5, 0.6], scale: [0.85, 0.9, 0.7], step: 0.97, maxSteps: 12 },
    hairJawWeights: 'zero',
    brownEye: { hueDeg: 28, saturationScale: 0.72 },
    lashesFollowHair: true,
    lashSkinWeights: true,
    socketSkin: { reachMm: 5, sampleMm: [5, 10], facingCos: 0.85, darken: 0.15 },
  },
  // 1.4.0 (round M): 1.3.0 with the nasal socket lining pulled toward the eyeball. The lining stays 2–4 mm off the 13 mm
  // eye (its socket was made for a 15.4 mm one), so 65° side views showed a hollow between iris and inner corner.
  // Target, falloff, clearance and nasal sector are estimates chosen on e2e-01/e2e-02 (the clearance is above the lid
  // lining's 0.1 mm, so the pull never undoes it).
  'face-eye-oral@1.4.0': {
    profile: 'face-eye-oral@1.4.0',
    eyeballRadiusMm: [10.5, 13.5],
    eyeballTargetMm: 13,
    outerShell: { gapMm: 0.1, bandDeg: 45, blendDeg: 10 },
    eyesRigid: true,
    lidLining: { clearanceMm: 0.1, falloffMm: 2, sweep: { yawDeg: 25, pitchDeg: 20, stepDeg: 5 } },
    lidFollow: { upper: { up: 0.7, down: 0.5 }, lower: { up: 0.2, down: 0.4 } },
    browSkin: { innerMm: 3, outerMm: 9 },
    bite: { lowerBackMm: 2, pitchStepDeg: 0.5, maxPitchDeg: 8 },
    mouthPocket: { innerMm: 15, outerMm: 35 },
    tongue: { anchor: [0.5, 0.5, 0.6], scale: [0.85, 0.9, 0.7], step: 0.97, maxSteps: 12 },
    hairJawWeights: 'zero',
    brownEye: { hueDeg: 28, saturationScale: 0.72 },
    lashesFollowHair: true,
    lashSkinWeights: true,
    socketSkin: { reachMm: 5, sampleMm: [5, 10], facingCos: 0.85, darken: 0.15 },
    socketPull: { reachMm: 5, facingCos: 0.85, nasalDeg: [45, 90], targetMm: 0.6, maxPullMm: 3.5, falloffMm: 1.5, clearanceMm: 0.25, backoff: 0.6, rounds: 6 },
  },
});

export interface SocketSpec {
  id: string;
  bone: string;
  /** fraction along the bone, head → tail */
  at: number;
  /** direction to cast outwards from the bone (rig space) */
  direction: [number, number, number];
  purpose: string;
}

/**
 * Data-driven attachment points: where equipment sits on whatever the character wears (the outermost surface).
 * Bones of the MakeHuman default rig: spine05 is the lowest spine bone and spine01 the highest (it ends at the neck).
 * On e2e-01 (stature 1.75 m) spine03 spans 1.09–1.16 m, spine02 1.16–1.30 m (the nipple line is 1.27 m) and spine01
 * 1.30–1.49 m. Part III put the chest badge and the back pack at the middle of spine03, 1.12 m: elbow height, under
 * the chest. Part IV moved them: the badge to the upper chest (spine01 at 0.15, about 1.33 m), the pack centre between
 * the shoulder blades (spine02 at 0.5, about 1.23 m).
 *
 * Part V (F4) turned the belt sockets 45° towards the back. Straight out to the side ([±1, 0, 0]), the arm hanging
 * in stand, sit, reach and overhead passes through a belt radio: the radio itself did not move, the arm and its sleeve
 * went into its upper corner, up to 21.7 mm on e2e-01-field. Turned 45° to the front, the thigh hits it in sit
 * (13.5 mm). At the back of the hip, 45°, the radio is clear in all seven test poses (docs/character-system/
 * EQUIPMENT_AND_VISOR.md).
 */
export const SOCKETS: SocketSpec[] = [
  { id: 'chest-badge', bone: 'spine01', at: 0.15, direction: [0, -1, 0], purpose: 'badge, ID card, chest light' },
  { id: 'belt-right', bone: 'pelvis.R', at: 0.6, direction: [-0.7071, 0.7071, 0], purpose: 'holster, tool pouch' },
  { id: 'belt-left', bone: 'pelvis.L', at: 0.6, direction: [0.7071, 0.7071, 0], purpose: 'radio, sample case' },
  { id: 'back-pack', bone: 'spine02', at: 0.5, direction: [0, 1, 0], purpose: 'backpack, oxygen unit' },
  { id: 'wrist-left', bone: 'lowerarm02.L', at: 0.95, direction: [0, -1, 0], purpose: 'wrist device' },
  { id: 'head-top', bone: 'head', at: 0.9, direction: [0, 0, 1], purpose: 'head lamp' },
];

/**
 * Equipment (0.4.0, docs/character-system/EQUIPMENT_AND_VISOR.md): procedural rigid parts. `box` and `cylinder` sit on
 * a socket (SOCKETS), oriented by the outermost surface there and seated on it under their whole base; `size` is
 * width × height × depth in metres (a cylinder: diameter, –, depth). `helmet` is a shell and a visor fitted around the
 * head and the hair. Presets are look-library materials (`id@version`).
 */
export const EQUIPMENT_SHAPES = ['box', 'cylinder', 'helmet'] as const;
export type EquipmentShape = (typeof EQUIPMENT_SHAPES)[number];
export interface EquipmentSpec {
  id: string;
  shape: EquipmentShape;
  socket?: string;
  size?: [number, number, number];
  preset?: string;
  /** helmet only: the visor's preset (default glass-visor) */
  visorPreset?: string;
}
export const EQUIPMENT_DEFAULT_PRESET = 'equipment-powdercoat@1.0.0';
export const VISOR_DEFAULT_PRESET = 'glass-visor@1.0.0';
/** smallest and largest dimension of a socket part (m) */
export const EQUIPMENT_SIZE_RANGE: [number, number] = [0.005, 0.5];

export interface AppearanceRequestEquipment {
  id: string;
  shape: EquipmentShape;
  socket?: string;
  size?: [number, number, number];
  surface: SurfaceAssignment;
  visor?: SurfaceAssignment;
}

export interface AppearanceSpec {
  id: string;
  items: string[];
  skin?: keyof typeof SKINS;
  eyes?: EyeColour;
  irisStudy?: boolean;
  poses?: string[];
  /**
   * where a garment vertex takes its skin weights from: `surface` (default) the skin point under it, `references` the
   * fitting's reference vertices (MakeHuman's way; kept for comparison, see CLOTHING_FIT_SYSTEM.md)
   */
  weightTransfer?: WeightTransfer;
  views?: { enabled?: boolean; samples?: number };
  /**
   * Parametric colour (0.3.0), sRGB hex. `hair`: the hair item (and the brows) recoloured from its texture, keeping the
   * texture's light and dark (its luminance relative to its mean). `items`: per garment or shoe, one colour per colour
   * region of its texture, darkest region first (the regions are found by clustering the texture: see
   * MATERIAL_ARCHITECTURE.md). Absent: the asset's own colours.
   */
  colours?: { hair?: string; items?: Record<string, string[]> };
  /**
   * Context-sensitive wear (0.4.0; accepted but not drawn by 0.3.0): 0 none (default) … 1 heavy; darkens and roughens
   * knees, elbows, seat, cuffs, hems and toes (a vertex-colour mask, MATERIAL_ARCHITECTURE.md).
   */
  wear?: number;
  equipment?: EquipmentSpec[];
  /** opt-in head-proxy corrections (FACE_CORRECTIONS); absent: none, the request and its hash as before */
  corrections?: FaceCorrectionProfile;
}

export const WEIGHT_TRANSFER = ['surface', 'references'] as const;
export type WeightTransfer = (typeof WEIGHT_TRANSFER)[number];
/**
 * the poses a dressed body is checked in; `bind` is the fitted state itself (no skinning); `present` (0.4.0) is P0, arms
 * down, the pose of the dressed views and the visual benchmark's close-ups
 */
export const APPEARANCE_POSES = ['bind', 'stand', 'walk', 'sit', 'reach', 'overhead', 'present'] as const;

export interface BodyRef {
  id: string;
  generatorVersion: string;
  geometryHash: string;
  request: unknown;
  factors: unknown;
}

export interface AppearanceRequestItem {
  id: string;
  kind: ItemKind;
  layer: Layer;
  order: number;
  zDepth: number;
  mhclo: string;
  material: CatalogItem['material'];
  clearance: number;
  covers: string[];
  /** the material preset and its conversions (surfaces.ts) */
  surface: SurfaceAssignment;
  /** recolour of the item's texture: one colour (hair) or one per colour region (garments, shoes) */
  tint?: { method: 'luminance' | 'regions'; colours: string[] };
}

export interface AppearanceRequest {
  schema: string;
  version: string;
  id: string;
  body: BodyRef;
  items: AppearanceRequestItem[];
  skin?: { diffuse: string; subsurface: { weight: number; radiusMm: [number, number, number] }; ior: number; roughness: number };
  eyes?: EyeColour;
  irisStudy: boolean;
  sockets: SocketSpec[];
  poses: string[];
  weightTransfer: WeightTransfer;
  pokeTolerance: number;
  coverLateral: number;
  /** gap kept between two shells of one item when one lies under the other (a work suit's built-in shirt under its bib) */
  selfLayerGap: number;
  views: { enabled: boolean; samples: number };
  exportGlb: boolean;
  /** surfaces of the parts that are not catalog items: skin and the head proxies (0.3.0) */
  surfaces: Partial<Record<SurfaceClass, SurfaceAssignment>>;
  surfacesVersion: string;
  wear: number;
  /** present only when the spec has equipment, so a request without it hashes as before */
  equipment?: AppearanceRequestEquipment[];
  /** present only when the spec names a correction profile, so a request without it hashes as before */
  corrections?: FaceCorrectionParams;
  requestHash?: string;
}

export function catalogItem(id: string): CatalogItem {
  const c = APPEARANCE_CATALOG.find((x) => x.id === id);
  if (!c) throw new Error(`unknown appearance item ${id}`);
  return c;
}

const value = (vs: PhysicalValue[], n: string) => vs.find((v) => v.name === n)!.value;

/** Most colour regions a garment texture is split into for recolouring. */
export const MAX_REGIONS = 3;

/** Problems with a spec, before anything runs: unknown items, two items on one layer of one region, two hairs. */
export function appearanceIssues(spec: AppearanceSpec): string[] {
  const out: string[] = [];
  const items = spec.items.map((id) => APPEARANCE_CATALOG.find((x) => x.id === id));
  spec.items.forEach((id, i) => {
    if (!items[i]) out.push(`unknown item ${id}`);
  });
  const known = items.filter((x): x is CatalogItem => !!x);
  if (new Set(spec.items).size !== spec.items.length) out.push('an item is listed twice');
  if (known.filter((x) => x.kind === 'hair').length > 1) out.push('more than one hair item');
  if (known.filter((x) => x.kind === 'shoes').length > 1) out.push('more than one pair of shoes');
  for (const l of LAYERS) {
    const g = known.filter((x) => x.kind === 'garment' && x.layer === l);
    if (g.length > 1) out.push(`two garments on layer ${l}: ${g.map((x) => x.id).join(', ')}`);
  }
  if (spec.skin && !SKINS[spec.skin]) out.push(`unknown skin ${spec.skin}`);
  if (spec.eyes && !EYES.includes(spec.eyes)) out.push(`unknown eye colour ${spec.eyes}`);
  for (const p of spec.poses ?? []) if (!(APPEARANCE_POSES as readonly string[]).includes(p)) out.push(`unknown pose ${p}`);
  if (spec.weightTransfer && !WEIGHT_TRANSFER.includes(spec.weightTransfer)) out.push(`unknown weight transfer ${spec.weightTransfer}`);
  const hex = /^#[0-9a-fA-F]{6}$/;
  if (spec.colours?.hair !== undefined) {
    if (!hex.test(spec.colours.hair)) out.push(`hair colour ${spec.colours.hair} is not #rrggbb`);
    if (!known.some((x) => x.kind === 'hair')) out.push('a hair colour without a hair item');
  }
  for (const [id, cs] of Object.entries(spec.colours?.items ?? {})) {
    const it = known.find((x) => x.id === id);
    if (!it) out.push(`colours for ${id}, which is not in the items`);
    else if (it.kind === 'hair') out.push(`${id}: a hair item takes colours.hair`);
    if (!Array.isArray(cs) || cs.length < 1 || cs.length > MAX_REGIONS) out.push(`${id}: 1–${MAX_REGIONS} colours`);
    else for (const c of cs) if (!hex.test(c)) out.push(`${id}: colour ${c} is not #rrggbb`);
  }
  if (spec.wear !== undefined && !(spec.wear >= 0 && spec.wear <= 1)) out.push(`wear ${spec.wear} is outside 0–1`);
  if (spec.corrections !== undefined && !(FACE_CORRECTION_PROFILES as readonly string[]).includes(spec.corrections)) {
    out.push(`unknown correction profile ${String(spec.corrections)} (known: ${FACE_CORRECTION_PROFILES.join(', ')})`);
  }
  out.push(...equipmentIssues(spec.equipment ?? [], known));
  return out;
}

function equipmentIssues(eq: EquipmentSpec[], items: CatalogItem[]): string[] {
  const out: string[] = [];
  const ids = new Set<string>();
  for (const e of eq) {
    if (!/^[a-z0-9-]+$/.test(e.id ?? '')) out.push(`equipment id ${e.id} is not lower-case letters, digits and hyphens`);
    if (ids.has(e.id)) out.push(`equipment ${e.id} is listed twice`);
    ids.add(e.id);
    if (!(EQUIPMENT_SHAPES as readonly string[]).includes(e.shape)) {
      out.push(`equipment ${e.id}: unknown shape ${e.shape}`);
      continue;
    }
    for (const ref of [e.preset, e.visorPreset]) if (ref && !lookMaterials.get(ref)) out.push(`equipment ${e.id}: unknown material preset ${ref}`);
    if (e.shape === 'helmet') {
      if (e.socket || e.size) out.push(`equipment ${e.id}: a helmet is fitted to the head (no socket or size)`);
      if (items.some((i) => i.kind === 'headwear')) out.push(`equipment ${e.id}: a helmet and a headwear item together`);
    } else {
      if (!e.socket || !SOCKETS.some((s) => s.id === e.socket)) out.push(`equipment ${e.id}: unknown socket ${e.socket}`);
      if (!Array.isArray(e.size) || e.size.length !== 3) out.push(`equipment ${e.id}: size is [width, height, depth] in metres`);
      else for (const v of e.size) if (!(v >= EQUIPMENT_SIZE_RANGE[0] && v <= EQUIPMENT_SIZE_RANGE[1])) out.push(`equipment ${e.id}: size ${v} m is outside ${EQUIPMENT_SIZE_RANGE.join('–')} m`);
    }
    if (e.visorPreset && e.shape !== 'helmet') out.push(`equipment ${e.id}: only a helmet has a visor`);
  }
  if (eq.filter((e) => e.shape === 'helmet').length > 1) out.push('more than one helmet');
  return out;
}

/** The request for appearance_gen.py. Its hash covers the body's geometry hash, so a new body is a new appearance. */
export function appearanceRequest(spec: AppearanceSpec, body: BodyRef): AppearanceRequest {
  const issues = appearanceIssues(spec);
  if (issues.length) throw new Error(`appearance ${spec.id}: ${issues.join('; ')}`);
  const items = spec.items.map(catalogItem);
  const req: AppearanceRequest = {
    schema: APPEARANCE_SCHEMA,
    version: APPEARANCE_VERSION,
    id: spec.id,
    // every object and array in the request is its own, never the caller's, the catalogue's or a preset's: editing one
    // request changes no other request (nor its hash), no spec and no table. Structural copies: the hash is as before.
    body: structuredClone(body),
    items: items.map((c, i) => ({
      id: c.id,
      kind: c.kind,
      layer: c.layer,
      order: i,
      zDepth: c.zDepth,
      mhclo: c.mhclo,
      material: structuredClone(c.material),
      clearance: LAYER_CLEARANCE[c.kind === 'hair' ? 'hair' : c.layer].value,
      covers: [...c.covers],
      surface: surfaceAssignment(c.kind === 'hair' ? 'hair' : c.kind, { itemId: c.id, textured: true }),
      ...(c.kind === 'hair' && spec.colours?.hair
        ? { tint: { method: 'luminance' as const, colours: [spec.colours.hair.toLowerCase()] } }
        : spec.colours?.items?.[c.id]
          ? { tint: { method: 'regions' as const, colours: spec.colours.items[c.id]!.map((x) => x.toLowerCase()) } }
          : {}),
    })),
    ...(spec.skin
      ? {
          skin: {
            diffuse: SKINS[spec.skin]!.diffuse,
            subsurface: {
              weight: value(SKIN_OPTICS, 'subsurfaceWeight'),
              radiusMm: [value(SKIN_OPTICS, 'subsurfaceRadiusR'), value(SKIN_OPTICS, 'subsurfaceRadiusG'), value(SKIN_OPTICS, 'subsurfaceRadiusB')],
            },
            ior: value(SKIN_OPTICS, 'ior'),
            roughness: value(SKIN_OPTICS, 'roughness'),
          },
        }
      : {}),
    ...(spec.eyes ? { eyes: spec.eyes } : {}),
    irisStudy: spec.irisStudy ?? false,
    sockets: structuredClone(SOCKETS),
    poses: [...(spec.poses ?? APPEARANCE_POSES)],
    weightTransfer: spec.weightTransfer ?? 'surface',
    pokeTolerance: APPEARANCE_TOLERANCE.pokeTolerance,
    coverLateral: APPEARANCE_TOLERANCE.coverLateral,
    selfLayerGap: LAYER_CLEARANCE.base.value,
    views: { enabled: spec.views?.enabled ?? true, samples: spec.views?.samples ?? 32 },
    exportGlb: true,
    surfaces: {
      skin: surfaceAssignment('skin', { textured: true }),
      eye: surfaceAssignment('eye', { textured: true }),
      brows: surfaceAssignment('brows', { textured: true }),
      lashes: surfaceAssignment('lashes', { textured: true }),
      teeth: surfaceAssignment('teeth', { textured: false }),
      tongue: surfaceAssignment('tongue', { textured: false }),
    },
    surfacesVersion: SURFACES_VERSION,
    wear: spec.wear ?? 0,
    ...(spec.equipment?.length
      ? {
          equipment: spec.equipment.map((e) => ({
            id: e.id,
            shape: e.shape,
            ...(e.socket ? { socket: e.socket } : {}),
            ...(e.size ? { size: [...e.size] as [number, number, number] } : {}),
            surface: surfaceAssignment('equipment', { textured: false, preset: e.preset ?? EQUIPMENT_DEFAULT_PRESET }),
            ...(e.shape === 'helmet' ? { visor: surfaceAssignment('equipment', { textured: false, preset: e.visorPreset ?? VISOR_DEFAULT_PRESET }) } : {}),
          })),
        }
      : {}),
    ...(spec.corrections ? { corrections: structuredClone(FACE_CORRECTIONS[spec.corrections]) } : {}),
  };
  // the brows take the hair colour: the same person's hair
  if (spec.colours?.hair) req.surfaces.brows = { ...req.surfaces.brows!, tint: { method: 'luminance', colours: [spec.colours.hair.toLowerCase()] } };
  // with a correction profile the lashes do too (without one they keep the texture's colour, as before)
  if (spec.colours?.hair && req.corrections?.lashesFollowHair) {
    req.surfaces.lashes = { ...req.surfaces.lashes!, tint: { method: 'luminance', colours: [spec.colours.hair.toLowerCase()] } };
  }
  req.requestHash = appearanceRequestHash(req);
  return req;
}

/** Hash of what decides the geometry: the body, the items and their clearances, the poses (not the views). */
export function appearanceRequestHash(req: AppearanceRequest): string {
  const { requestHash: _h, views: _v, irisStudy: _i, ...rest } = req;
  return hash16({ ...rest, body: { id: req.body.id, generatorVersion: req.body.generatorVersion, geometryHash: req.body.geometryHash } });
}

export interface LayerResolve {
  before: { inside: number; withinClearance: number; maxDepthMm: number };
  after: { inside: number; withinClearance: number; maxDepthMm: number; left?: Array<{ vertex: number; depthMm: number; lateralMm: number }> };
  moved: number;
  maxMoveMm: number;
}

export interface AppearanceResult {
  version: string;
  requestHash?: string;
  body: { geometryHash: string; generatorVersion: string; unchanged: boolean };
  items: Record<
    string,
    {
      kind: ItemKind;
      layer: Layer;
      vertices: number;
      layerResolve: LayerResolve;
      coveredSkinVertices: number;
      geometryHash: string;
      scalpCoverage?: number;
      scalpVertices?: number;
      clippingVertices?: number;
    }
  >;
  poses: Record<
    string,
    Record<
      string,
      {
        pokeThrough?: number;
        pokeMaxMm?: number;
        covered?: number;
        clippingVertices?: number;
        /** per inner item under this one: its covered vertices showing through, and how many it has covered */
        layerPoke?: Record<string, { pokeThrough: number; covered: number; pokeMaxMm: number }>;
        /** visible skin the item does not cover that is inside it (a hand on a trouser leg); reported, not judged */
        contactInside?: { vertices: number; regions: Record<string, number>; maxDepthMm?: number; p90DepthMm?: number };
        /** hair only (0.4.0): its vertices inside each garment or headwear, as in `hairGarment` */
        inGarments?: Record<string, HairInGarment>;
      }
    >
  >;
  /**
   * Hair against garments and headwear (0.4.0), in the bind pose: hair vertices inside an item's surface within 4 cm.
   * `inside` up to the item's clearance deep is contact (hair lying on a collar); `penetrating` is deeper. Reported.
   */
  hairGarment?: { bind: Record<string, Record<string, HairInGarment>> };
  /** wear mask per item (0.4.0): mean and max of the mask, share of vertices over 0.25 per zone, the noise seed */
  wear?: Record<string, { mean: number; max: number; zonesOver025: Record<string, number>; seed: number }>;
  equipment?: Record<string, EquipmentResult>;
  sockets: Record<string, { bone: string; surface: string; position: number[]; normal: number[]; depthFromBoneMm: number } | null>;
}

export interface HairInGarment {
  inside: number;
  penetrating: number;
  maxDepthMm: number;
}

export interface EquipmentResult {
  shape?: EquipmentShape;
  error?: string;
  bone?: string;
  preset?: string;
  visorPreset?: string;
  socket?: string;
  /** socket parts: the surface it sits on and how far it was lifted to clear the surface under its whole base */
  surface?: string;
  liftMm?: number;
  sizeMm?: number[];
  /** helmet: ellipsoid radii, the smallest room left over the head and the hair, the visor's distance to the face */
  radiiMm?: number[];
  minClearanceMm?: number;
  visorToFaceMm?: number;
  fittedPoints?: { head: number; hair: number; covered: number };
  /** per pose: equipment vertices inside the skin or a garment (deeper than the poke tolerance), per layer */
  poses?: Record<string, { penetrating: Record<string, { vertices: number; maxDepthMm: number }> }>;
}

export interface AppearanceCheck {
  id: string;
  measured: number;
  limit: string;
  pass: boolean;
}

/** Judge a dressed result: the body unchanged, layers resolved, no poke-through or hair clipping beyond tolerance. */
export function appearanceChecks(req: AppearanceRequest, r: AppearanceResult): AppearanceCheck[] {
  const t = APPEARANCE_TOLERANCE;
  const out: AppearanceCheck[] = [];
  // the rebuilt body has the generated body's geometry hash; a correction profile may then move a few of its vertices
  // (the lid lining: corrections.lidLining in the result), reported as `unchanged: false` and accepted only with a profile
  const same = r.body.geometryHash === req.body.geometryHash;
  const moved = r.body.unchanged === false;
  out.push({
    id: 'body.unchanged',
    measured: same && !moved ? 1 : 0,
    limit: `geometry hash ${req.body.geometryHash}${req.corrections ? `; vertices moved by ${req.corrections.profile} accepted` : ''}`,
    pass: same && (!moved || !!req.corrections),
  });
  for (const it of req.items) {
    const m = r.items[it.id];
    if (!m) {
      out.push({ id: `${it.id}.present`, measured: 0, limit: 'item in the result', pass: false });
      continue;
    }
    out.push({ id: `${it.id}.inside`, measured: m.layerResolve.after.inside, limit: `= ${t.insideAfterResolve}`, pass: m.layerResolve.after.inside <= t.insideAfterResolve });
    if (it.kind === 'hair') {
      const cov = m.scalpCoverage ?? 0;
      out.push({ id: `${it.id}.scalpCoverage`, measured: cov, limit: `≥ ${t.hairCoverage}`, pass: cov >= t.hairCoverage });
    }
    for (const [pose, row] of Object.entries(r.poses)) {
      const p = row[it.id];
      if (!p) continue;
      if (it.kind === 'hair') {
        const f = (p.clippingVertices ?? 0) / Math.max(1, m.vertices);
        out.push({ id: `${it.id}.${pose}.clipping`, measured: Math.round(f * 1e4) / 1e4, limit: `≤ ${t.hairClippingFraction}`, pass: f <= t.hairClippingFraction });
      } else if (p.covered) {
        const f = (p.pokeThrough ?? 0) / p.covered;
        out.push({ id: `${it.id}.${pose}.pokeThrough`, measured: Math.round(f * 1e4) / 1e4, limit: `≤ ${t.pokeThroughFraction}`, pass: f <= t.pokeThroughFraction });
      }
      for (const [inner, lp] of Object.entries(p.layerPoke ?? {})) {
        if (!lp.covered) continue;
        const f = lp.pokeThrough / lp.covered;
        out.push({ id: `${inner}.under.${it.id}.${pose}`, measured: Math.round(f * 1e4) / 1e4, limit: `≤ ${t.layerPokeThroughFraction}`, pass: f <= t.layerPokeThroughFraction });
      }
    }
  }
  // equipment (0.4.0): built, and clear of the skin and every garment where it was fitted (the bind pose). Posed
  // penetration of a rigid part on a skinned surface is reported in the result, not judged here (as skin contact).
  for (const e of req.equipment ?? []) {
    const m = r.equipment?.[e.id];
    out.push({ id: `equipment.${e.id}.present`, measured: m && !m.error ? 1 : 0, limit: 'built', pass: !!m && !m.error });
    if (!m || m.error) continue;
    const bind = Object.values(m.poses?.bind?.penetrating ?? {}).reduce((s, v) => s + v.vertices, 0);
    out.push({ id: `equipment.${e.id}.bind.penetrating`, measured: bind, limit: '= 0', pass: bind === 0 });
  }
  return out;
}

/** Fingerprint of a dressed character's appearance, separate from the anatomy fingerprint (it depends on it). */
export function appearanceFingerprint(req: AppearanceRequest, r: Pick<AppearanceResult, 'items'>): string {
  return hash16({ request: req.requestHash ?? appearanceRequestHash(req), items: Object.fromEntries(Object.entries(r.items).map(([k, v]) => [k, v.geometryHash])) });
}

/**
 * The appearance fingerprint split in two layers (0.3.0): `geometry` (the body, the items, their fit, and the shape,
 * socket and size of the equipment) and `look` (material presets, colours, wear, skin and eye textures). A colour or
 * material change moves `look` only; the fitted geometry, the body and the identity keep their fingerprints, so nothing
 * downstream of the geometry needs re-validation.
 */
export function appearanceLayers(req: AppearanceRequest, r: Pick<AppearanceResult, 'items'>): { geometry: string; look: string } {
  const geometry = hash16({
    body: req.body.geometryHash,
    items: req.items.map((i) => ({ id: i.id, layer: i.layer, clearance: i.clearance, mhclo: i.mhclo })),
    weightTransfer: req.weightTransfer,
    fitted: Object.fromEntries(Object.entries(r.items).map(([k, v]) => [k, v.geometryHash])),
    // the corrections move the head proxies and the hair's weights; present only with a profile (hash as before without)
    ...(req.corrections ? { corrections: req.corrections } : {}),
    // what the build makes of a part; its materials are in `look`. Present only with equipment (hash as before without)
    ...(req.equipment?.length ? { equipment: req.equipment.map((e) => ({ id: e.id, shape: e.shape, socket: e.socket, size: e.size })) } : {}),
  });
  const look = hash16({
    items: req.items.map((i) => ({ id: i.id, material: i.material, surface: i.surface.preset, tint: i.tint ?? null })),
    surfaces: Object.fromEntries(Object.entries(req.surfaces).map(([k, v]) => [k, { preset: v!.preset, tint: v!.tint ?? null }])),
    skin: req.skin ?? null,
    eyes: req.eyes ?? null,
    wear: req.wear,
    equipment: (req.equipment ?? []).map((e) => ({ id: e.id, surface: e.surface.preset, visor: e.visor?.preset ?? null })),
    // the recoloured brown eye texture is a look change too
    ...(req.corrections ? { brownEye: req.corrections.brownEye } : {}),
  });
  return { geometry, look };
}
