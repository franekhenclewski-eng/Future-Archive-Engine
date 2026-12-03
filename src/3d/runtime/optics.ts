/** Pure camera optics helpers (no three.js import: unit-testable in node). */

/**
 * Bokeh blur factor for a thin lens: circle of confusion as a fraction of frame height per metre of
 * defocus, linearised around the focus distance s (BokehShader's CoC is linear in |d − s|).
 *   c(d) ≈ f² / (N · s²) · |d − s| / gate     (f focal length m, N f-stop, gate = 36 mm vertical)
 * A 0.6 factor compensates the linearisation overestimating CoC behind the subject.
 */
export function dofAperture(focalMm: number, fStop: number, focus: number): number {
  const f = focalMm / 1000;
  return ((f * f) / (fStop * Math.max(0.3, focus) ** 2 * 0.036)) * 0.6;
}

/** Default f-stop when a shot does not set one: shallow for close sizes, moderate otherwise. */
export function defaultFStop(size: string): number {
  return size === 'close' || size === 'extreme-close' || size === 'insert' ? 2.8 : 4;
}
