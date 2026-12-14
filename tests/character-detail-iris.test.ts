import { describe, expect, it } from 'vitest';
import { characterSystem } from '../src/engines/character/index.js';
import { IRIS_RANGES, MAKEHUMAN_EYE_WINDOWS, checkIris, measureIris, rgbToHsv } from '../src/engines/character-detail/iris.js';
import type { RgbImage } from '../src/lib/media/image.js';

/** A synthetic eye texture in the MakeHuman layout: grey sclera, an iris disc of one colour, a black pupil. */
function eyeTexture(iris: [number, number, number], size = 256): RgbImage {
  const data = new Uint8Array(size * size * 3);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let c: [number, number, number] = [200, 196, 190];
      for (const w of MAKEHUMAN_EYE_WINDOWS) {
        const d = Math.hypot(x - w.cx * size, y - w.cy * size) / size;
        if (d < 0.11) c = iris;
        if (d < 0.03) c = [8, 6, 5];
      }
      data.set(c, 3 * (y * size + x));
    }
  }
  return { width: size, height: size, data };
}

describe('iris colour of an eye texture (Part V §5, §9)', () => {
  it('has a range for every catalogue eye colour and no other', () => {
    expect(Object.keys(IRIS_RANGES).sort()).toEqual([...characterSystem.appearance.EYES].sort());
  });

  it('converts sRGB code values to HSV', () => {
    expect(rgbToHsv(255, 0, 0)).toEqual({ hueDeg: 0, saturation: 1, value: 1 });
    expect(rgbToHsv(0, 0, 255).hueDeg).toBe(240);
    expect(rgbToHsv(128, 128, 128).saturation).toBe(0);
  });

  it('finds both pupils and measures the iris ring, not the pupil or the sclera', () => {
    const m = measureIris(eyeTexture([110, 70, 35]));
    expect(m.eyes).toHaveLength(2);
    for (const [e, w] of m.eyes.map((e, i) => [e, MAKEHUMAN_EYE_WINDOWS[i]] as const)) {
      expect(Math.abs(e.pupil[0] - w.cx * 256)).toBeLessThan(1.5);
      expect(Math.abs(e.pupil[1] - w.cy * 256)).toBeLessThan(1.5);
      expect(e.meanSrgb).toEqual([110, 70, 35]);
    }
  });

  it('passes an orange-brown iris as brown and fails a red one (the MakeHuman brown texture measures about hue 10°)', () => {
    expect(checkIris('brown', measureIris(eyeTexture([110, 70, 35]))).status).toBe('PASS');
    const red = checkIris('brown', measureIris(eyeTexture([69, 15, 3])));
    expect(red.status).toBe('FAIL');
    expect(red.detail).toMatch(/hue .* outside 15–45°/);
  });

  it('separates blue from green and refuses an unknown colour', () => {
    expect(checkIris('blue', measureIris(eyeTexture([38, 77, 93]))).status).toBe('PASS');
    expect(checkIris('green', measureIris(eyeTexture([38, 77, 93]))).status).toBe('FAIL');
    expect(() => checkIris('violet', measureIris(eyeTexture([38, 77, 93])))).toThrow(/no range/);
  });

  it('refuses an image that is not 8-bit RGB', () => {
    expect(() => measureIris({ width: 4, height: 4, data: new Uint8Array(10) })).toThrow(/8-bit RGB/);
  });
});
