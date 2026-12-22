/**
 * Geometry of the procedural character as plain numbers (no THREE): the rig proportions and the boot dimensions the
 * runtime builder uses (runtime/character.ts buildRig, runtime/outfits.ts shoe), shared with the locomotion planner
 * (character/gait), which must know the drawn leg and foot without loading three.
 *
 * All lengths are fractions of the character's height H unless stated otherwise.
 */

/** Proportions as fractions of height H (docs/VISUAL_BIBLE.md §7). */
export const PROPORTIONS = {
  pelvis: 0.555,
  spine: 0.02,
  chest: 0.13,
  neck: 0.135,
  head: 0.035,
  shoulderY: 0.113,
  upperArm: 0.182,
  forearm: 0.15,
  hipY: -0.02,
  hipX: 0.052,
  thigh: 0.245,
  shin: 0.245,
  ankle: 0.045,
};

/** Girth factor of a character's build (runtime/character.ts buildRig `g`). */
export function girth(build: number): number {
  return 1 + build * 0.18;
}

/** Hip joint offset from the pelvis centre, as a fraction of H: wider for a narrow frame, scaled with girth. */
export function hipShare(frame: number, build: number): number {
  return PROPORTIONS.hipX * (1 + 0.12 * (1 - frame)) * Math.sqrt(girth(build));
}

/** The toe (MTP) joint relative to the ankle joint, fractions of H: [x, y, z] (runtime/character.ts buildRig). */
export const TOE_JOINT: [number, number, number] = [0, -PROPORTIONS.ankle + 0.01, 0.1];

/**
 * Boot dimensions of runtime/outfits.ts `shoe()`. Every value is a fraction of H; `width` is scaled by `narrow` for
 * lab coats and civilian clothes and by `wide` otherwise. Positions are in the joint frame named (ankle or toe).
 */
export const BOOT = {
  width: 0.05,
  narrow: 0.92,
  wide: 1.05,
  /** heel and midfoot capsule on the ankle: radius = width·radius, length, centre (y as a share of the ankle height), squash */
  heel: { radius: 0.5, length: 0.075, yOfAnkle: -0.55, z: 0.035, squash: 0.62 },
  /** sole box on the ankle: size [width·wScale, h, d], centre [0, −ankle + y, z] */
  sole: { wScale: 1.02, h: 0.013, d: 0.125, y: 0.0065, z: 0.03 },
  /** shaft cylinder on the ankle: radii, height (tall or short boots), centre y = yOfAnkle·ankle + height/2 */
  shaft: { rTop: 0.03, rBottom: 0.033, tall: 0.085, short: 0.035, yOfAnkle: -0.3 },
  /** toe cap ellipsoid on the toe joint: radius = width·radius, scale, centre */
  toeCap: { radius: 0.52, scale: [1, 0.62, 1.15] as [number, number, number], y: 0.012, z: 0.012 },
  /** toe sole box on the toe joint: size [width·wScale, h, d], centre [0, y, z] */
  toeSole: { wScale: 1.02, h: 0.012, d: 0.045, y: -0.004, z: 0.012 },
} as const;

/** Outfit bases that wear the narrow shoe. */
export const NARROW_SHOE_BASES: readonly string[] = ['lab-coat', 'civilian'];

/** Boot width (m) of an outfit base for a character of height H. */
export function bootWidth(H: number, outfitBase: string): number {
  return BOOT.width * H * (NARROW_SHOE_BASES.includes(outfitBase) ? BOOT.narrow : BOOT.wide);
}
