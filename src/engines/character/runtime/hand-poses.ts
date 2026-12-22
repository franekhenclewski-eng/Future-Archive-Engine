/**
 * Hand poses as plain numbers (no THREE): the grip presets and their blend, shared by the clips (clips.ts), the hand
 * rig (hand.ts, which re-exports them) and node-side code that must not load three (the locomotion planner's acting
 * envelope, runtime/acting-pelvis.ts).
 */

/** [curl 0..1 (all fingers), index curl override 0..1, thumb 0..1 (opposition/curl), spread 0..1]. */
export type HandPose = [number, number, number, number];

export const GRIPS: Record<string, HandPose> = {
  relaxed: [0.32, 0.26, 0.25, 0.15],
  fist: [1, 1, 0.9, 0],
  hold: [0.78, 0.74, 0.75, 0.05], // cylinder grip (flashlight, tool, handle)
  flat: [0.18, 0.15, 0.35, 0.05], // supporting a tablet / clipboard from below
  pinch: [0.85, 0.48, 0.62, 0], // small object between thumb and index
  edge: [0.5, 0.35, 0.95, 0], // the edge of a board between the fingers and the thumb (tablet carried at the side)
  point: [0.95, 0, 0.75, 0],
  spread: [0.05, 0.05, 0.1, 1],
  hover: [0.4, 0.15, 0.4, 0.2], // over a keyboard / panel
};

export function blendHand(a: HandPose, b: HandPose, w: number): HandPose {
  if (w <= 0) return a;
  return [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[2] + (b[2] - a[2]) * w, a[3] + (b[3] - a[3]) * w];
}
