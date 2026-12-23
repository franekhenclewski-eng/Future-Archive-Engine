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

/** Looseness of the trousers over the leg, per outfit base (runtime/outfits.ts FIT). */
export const LEG_FIT: Record<string, number> = { 'expedition-parka': 1.08, biosuit: 1.1, 'lab-coat': 1.06, 'tech-uniform': 1.1, civilian: 1.02 };

/**
 * What runtime/outfits.ts draws around the knee joint, in the joint frame, as fractions of H. The radii of the cap, the
 * folds and the ribs grow with the girth and the looseness of the trousers. A fold is a ring around the shin: its depth
 * is its size from front to back as a share of the width.
 */
export const KNEE = {
  cap: 0.04,
  /** the folds of the trousers: `lift` over the joint, less the share `along` of the shin */
  folds: { radius: 0.0435, tube: 0.004, depth: 0.95, along: [0.04, 0.1], lift: 0.01 },
  /** the ribs of a biosuit: `top` over the joint, less `below` */
  ribs: { radius: 0.043, tube: 0.0045, depth: 0.9, top: 0.02, below: [0, 0.035, 0.07] },
  /** the hard pad of the gear 'knee-pads': half an ellipsoid that opens to the front (scale: across, forward, up), centre */
  pad: { radius: 0.045, scale: [0.9, 1, 0.55] as [number, number, number], y: -0.015, z: 0.03 },
} as const;

/** The front of the drawn knee in the shin's sagittal plane: [up along the shin, forward] of the knee joint (m). */
export function kneeOutline(H: number, build: number, outfitBase: string, kneePads = false): Array<[number, number]> {
  const loose = girth(build) * (LEG_FIT[outfitBase] ?? 1);
  const out: Array<[number, number]> = [];
  const { cap, folds, ribs, pad } = KNEE;
  const ring = (r: { radius: number; tube: number; depth: number }, y: number, cos: number, sin: number) => out.push([(y + r.tube * sin) * H, (r.radius * loose + r.tube * cos) * r.depth * H]);
  for (let deg = -90; deg <= 90; deg += 10) {
    const cos = Math.cos((deg * Math.PI) / 180);
    const sin = Math.sin((deg * Math.PI) / 180);
    out.push([cap * loose * sin * H, cap * loose * cos * H]);
    for (const k of folds.along) ring(folds, folds.lift - k * PROPORTIONS.shin, cos, sin);
    if (outfitBase === 'biosuit') for (const k of ribs.below) ring(ribs, ribs.top - k, cos, sin);
    if (kneePads) out.push([(pad.y + pad.radius * pad.scale[2] * sin) * H, (pad.z + pad.radius * pad.scale[1] * cos) * H]);
  }
  return out;
}

/**
 * How high the knee joint is over the floor when the character kneels on it: the front of the knee (`outline`, see
 * kneeOutline) touches the floor and the shin goes up from there to an ankle at the height `ankle`.
 */
export function kneelingKnee(outline: ReadonlyArray<[number, number]>, shin: number, ankle: number): number {
  let knee = 0;
  // the tilt of the shin depends on the height of the knee, a little: the iteration settles within a few steps
  for (let i = 0; i < 12; i++) {
    const sin = Math.min(1, Math.max(-1, (ankle - knee) / shin));
    const cos = Math.sqrt(1 - sin * sin);
    knee = Math.max(...outline.map(([y, z]) => y * sin + z * cos));
  }
  return knee;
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
  /**
   * The shaft goes with the shin (it is on the knee joint), from the ankle joint up to the height of a tall or a short
   * boot; a ball of the radius rBottom on the ankle joint closes it below, whatever the angle of the foot. A shaft that is
   * rigid with the foot stands up from it, empty, while the shin leans 36 to 54 degrees out of it (steps, push-off of a run).
   */
  shaft: { rTop: 0.03, rBottom: 0.0325, tall: 0.0715, short: 0.0215 },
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
