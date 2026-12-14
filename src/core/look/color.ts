/**
 * Colour helpers shared by the look library, both renderers and the colour metrics (pure, no three.js).
 * All "linear" colours are scene-linear Rec.709 / sRGB primaries, the working space of Three.js and of Blender's
 * default scene-linear role.
 */
export type Rgb = [number, number, number];

export const srgbToLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
export const linearToSrgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

/** '#rrggbb' → linear RGB. */
export function hexToLinear(hex: string): Rgb {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`bad colour "${hex}"`);
  const n = parseInt(m[1], 16);
  return [srgbToLinear(((n >> 16) & 255) / 255), srgbToLinear(((n >> 8) & 255) / 255), srgbToLinear((n & 255) / 255)];
}

/** Relative luminance of a linear Rec.709 colour. */
export const luminance = (c: Rgb) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

/**
 * Chromaticity of a black body at `kelvin` (1667–25000 K) on the CIE 1931 Planckian locus (Kim et al. 2002 cubic
 * spline), converted to linear Rec.709 and normalised so the largest channel is 1: the colour of a light of that
 * colour temperature, with its brightness left to the light's intensity. Below 1667 K / above 25000 K it clamps.
 */
export function kelvinToRgb(kelvin: number): Rgb {
  const T = Math.min(25000, Math.max(1667, kelvin));
  const t = 1e3 / T;
  const x = T <= 4000 ? -0.2661239 * t ** 3 - 0.234358 * t ** 2 + 0.8776956 * t + 0.17991 : -3.0258469 * t ** 3 + 2.1070379 * t ** 2 + 0.2226347 * t + 0.24039;
  const y =
    T <= 2222
      ? -1.1063814 * x ** 3 - 1.3481102 * x ** 2 + 2.18555832 * x - 0.20219683
      : T <= 4000
        ? -0.9549476 * x ** 3 - 1.37418593 * x ** 2 + 2.09137015 * x - 0.16748867
        : 3.081758 * x ** 3 - 5.8733867 * x ** 2 + 3.75112997 * x - 0.37001483;
  const X = x / y;
  const Z = (1 - x - y) / y;
  const rgb: Rgb = [3.2404542 * X - 1.5371385 - 0.4985314 * Z, -0.969266 * X + 1.8760108 + 0.041556 * Z, 0.0556434 * X - 0.2040259 + 1.0572252 * Z];
  const clamped = rgb.map((c) => Math.max(0, c)) as Rgb;
  const max = Math.max(...clamped);
  return clamped.map((c) => c / max) as Rgb;
}

/** Linear RGB → CIELAB (D65). */
export function linearToLab(c: Rgb): Rgb {
  const X = (0.4124564 * c[0] + 0.3575761 * c[1] + 0.1804375 * c[2]) / 0.95047;
  const Y = 0.2126729 * c[0] + 0.7151522 * c[1] + 0.072175 * c[2];
  const Z = (0.0193339 * c[0] + 0.119192 * c[1] + 0.9503041 * c[2]) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 / 116) * t + 16 / 116);
  return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
}

/** CIE76 colour difference of two linear colours (ΔE*ab; 1 ≈ just noticeable, 2–3 noticeable, >10 different). */
export function deltaE(a: Rgb, b: Rgb): number {
  const p = linearToLab(a);
  const q = linearToLab(b);
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}
