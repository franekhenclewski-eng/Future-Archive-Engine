/**
 * Foot-contact measurement (pure; samples come from the runtime's FAE.feet, src/cli/foot-contact.ts).
 *
 * Expected contact comes from the animation, not from the result: the character controller publishes, per frame
 * and foot, whether the foot should be on the floor (`expect`: planted while not stepping unless a clip moves it —
 * kneel's lunge, crouch-inspect's squat on the toes; while walking, the flat-foot part of each leg's stance phase). A foot that
 * slides *and* lifts (a leg swung by the hips) is therefore still measured. Without `expect` (older runtimes) a
 * foot counts as in contact while its ankle and toe are within `tolerance` of the lowest height they reach (heights
 * relative to the character's ground point, so raised floors are handled). During expected contact a planted foot
 * must not move horizontally; what it does move is foot slide (foot skating). Per foot and per contact interval:
 *
 *   drift  largest horizontal distance of the ankle from where the interval started (m)
 *   slide  horizontal path length of the ankle over the interval (m)
 *   speed  largest horizontal ankle speed between two contact frames (m/s)
 *   jitter RMS of the per-frame horizontal ankle steps during contact (m): contact stability
 *   bob    largest range of ankle height within one contact interval (m): a planted foot that pumps up and down
 *   lowAnkle / lowToe / highAnkle  lowest ankle and toe, highest ankle height above the ground point during contact
 *          (m; null without contact). Against the standing rest heights: penetration (lower) or floating (higher)
 *
 * A heel strike or toe-off is not expected contact (the foot is not flat), so a walk cycle's roll is not slide.
 */
export type Vec3 = [number, number, number];

export interface FootSample {
  frame: number;
  /** character root (ground point) */
  root: Vec3;
  heading: number;
  L: { ankle: Vec3; toe: Vec3 };
  R: { ankle: Vec3; toe: Vec3 };
  /** feet the animation expects on the floor at this frame */
  expect?: { L: boolean; R: boolean };
}

export interface FootContactResult {
  side: 'L' | 'R';
  /** frames in contact / frames sampled */
  contactFrames: number;
  frames: number;
  intervals: number;
  drift: number;
  slide: number;
  speed: number;
  jitter: number;
  bob: number;
  lowAnkle: number | null;
  lowToe: number | null;
  highAnkle: number | null;
}

const flat = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[2] - b[2]);

export function measureFootContact(samples: FootSample[], fps: number, tolerance = 0.01): FootContactResult[] {
  const out: FootContactResult[] = [];
  for (const side of ['L', 'R'] as const) {
    const ankleH = samples.map((s) => s[side].ankle[1] - s.root[1]);
    const toeH = samples.map((s) => s[side].toe[1] - s.root[1]);
    const ankleMin = Math.min(...ankleH);
    const toeMin = Math.min(...toeH);
    const contact = samples.map((s, i) => (s.expect ? s.expect[side] : ankleH[i] - ankleMin <= tolerance && toeH[i] - toeMin <= tolerance));
    const r: FootContactResult = {
      side,
      contactFrames: contact.filter(Boolean).length,
      frames: samples.length,
      intervals: 0,
      drift: 0,
      slide: 0,
      speed: 0,
      jitter: 0,
      bob: 0,
      lowAnkle: null,
      lowToe: null,
      highAnkle: null,
    };
    let start = -1;
    let sq = 0;
    let steps = 0;
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < samples.length; i++) {
      if (!contact[i]) {
        start = -1;
        continue;
      }
      r.lowAnkle = Math.min(r.lowAnkle ?? Infinity, ankleH[i]);
      r.lowToe = Math.min(r.lowToe ?? Infinity, toeH[i]);
      r.highAnkle = Math.max(r.highAnkle ?? -Infinity, ankleH[i]);
      // consecutive frames only: a gap in the sampled frames ends the interval
      if (start < 0 || samples[i].frame !== samples[i - 1].frame + 1) {
        start = i;
        r.intervals++;
        lo = hi = ankleH[i];
        continue;
      }
      lo = Math.min(lo, ankleH[i]);
      hi = Math.max(hi, ankleH[i]);
      r.bob = Math.max(r.bob, hi - lo);
      const step = flat(samples[i][side].ankle, samples[i - 1][side].ankle);
      r.slide += step;
      sq += step * step;
      steps++;
      r.speed = Math.max(r.speed, step * fps);
      r.drift = Math.max(r.drift, flat(samples[i][side].ankle, samples[start][side].ankle));
    }
    r.jitter = steps ? Math.sqrt(sq / steps) : 0;
    out.push(r);
  }
  return out;
}
