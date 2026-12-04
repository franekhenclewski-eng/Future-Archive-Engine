/** Lighting intent: intentional darkness vs underexposure, subject readability, document/screen clipping. */
import { describe, expect, it } from 'vitest';
import { centreClipped, exposureVerdict, lumaStats, pickSubject, subjectWindow } from '../src/engines/qc/analysis.js';
import { lightingQc } from '../src/core/style.js';

const W = 108;
const H = 192;
const frame = (f: (x: number, y: number) => number) => {
  const px = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) px[y * W + x] = f(x, y);
  return px;
};
// a dark frame (mean ~7) with a rim-lit figure around the centre: bright edge against black
const rimLit = frame((x, y) => (y > 60 && y < 130 && Math.abs(x - 54) >= 8 && Math.abs(x - 54) < 11 ? 120 : Math.abs(x - 54) < 8 && y > 60 && y < 130 ? 3 : 7));
// the same darkness with nothing in it: no edge, no highlight
const murky = frame(() => 7);
const head: [number, number] = [0, 0.3]; // centre, upper third

describe('lighting intent', () => {
  it('subject window sees a rim light that the frame average hides', () => {
    const s = subjectWindow(rimLit, W, H, head, 0.4);
    expect(s.highlight).toBeGreaterThanOrEqual(lightingQc.subjectMinHighlight);
    expect(s.contrast).toBeGreaterThanOrEqual(lightingQc.subjectMinContrast);
    const m = subjectWindow(murky, W, H, head, 0.4);
    expect(m.contrast).toBe(0);
  });

  it('a dark shot without intent is reported as dark even when the subject reads', () => {
    const v = exposureVerdict('S', [lumaStats(rimLit)], { subject: [subjectWindow(rimLit, W, H, head, 0.4)] });
    expect(v.verdict).toBe('dark');
    expect(v.subject?.readable).toBe(true);
  });

  it('low-key intent accepts darkness only while the subject reads', () => {
    expect(exposureVerdict('S', [lumaStats(rimLit)], { intent: 'low-key', subject: [subjectWindow(rimLit, W, H, head, 0.4)] }).verdict).toBe('low-key');
    expect(exposureVerdict('S', [lumaStats(murky)], { intent: 'low-key', subject: [subjectWindow(murky, W, H, head, 0.4)] }).verdict).toBe('unreadable');
  });

  it('low-key intent never hides a black frame', () => {
    const black = frame(() => 1);
    expect(exposureVerdict('S', [lumaStats(black)], { intent: 'low-key' }).verdict).toBe('black');
  });

  it('low-key without a character reads by its practicals', () => {
    const practical = frame((x, y) => (x > 44 && x < 64 && y > 85 && y < 105 ? 230 : 2)); // a lamp, ~2 % of the frame, in crushed black
    expect(exposureVerdict('S', [lumaStats(practical)]).verdict).toBe('crushed');
    expect(exposureVerdict('S', [lumaStats(practical)], { intent: 'low-key' }).verdict).toBe('low-key');
    expect(exposureVerdict('S', [lumaStats(murky)], { intent: 'low-key' }).verdict).toBe('unreadable');
  });

  it('insert shots: a clipped document in the centre is flagged, a readable one is not', () => {
    const blownDoc = frame((x, y) => (x > 40 && x < 61 && y > 80 && y < 111 ? 252 : x > 25 && x < 83 && y > 50 && y < 140 ? 200 : 40)); // a burnt-out patch in the page
    const goodDoc = frame((x, y) => (x > 25 && x < 83 && y > 50 && y < 140 ? (y % 6 === 0 ? 60 : 215) : 40));
    expect(centreClipped(blownDoc, W, H)).toBeGreaterThan(lightingQc.insertMaxClipped);
    expect(centreClipped(goodDoc, W, H)).toBe(0);
    expect(exposureVerdict('S', [lumaStats(blownDoc)], { centreClipped: [centreClipped(blownDoc, W, H)] }).verdict).toBe('clipped');
    expect(exposureVerdict('S', [lumaStats(goodDoc)], { centreClipped: [centreClipped(goodDoc, W, H)] }).verdict).toBe('ok');
  });

  it('high-key intent tolerates more clipped white than normal', () => {
    const bright = frame((x) => (x % 8 === 0 ? 255 : 170)); // ~12.5 % clipped
    expect(exposureVerdict('S', [lumaStats(bright)]).verdict).toBe('blown');
    expect(exposureVerdict('S', [lumaStats(bright)], { intent: 'high-key' }).verdict).not.toBe('blown');
  });

  it('subject is the tallest visible, unoccluded, on-screen-intended character', () => {
    const shot = { characters: [{ cast: 'lead' }, { cast: 'tech', framing: 'offscreen' }, { cast: 'guard' }] } as never;
    const v = (cast: string, height: number, extra = {}) => ({ cast, head: true, chest: true, feet: true, headOccluded: false, height, headNdc: [0, 0] as [number, number], ...extra });
    expect(pickSubject(shot, [v('lead', 0.3), v('tech', 0.9), v('guard', 0.5)])?.cast).toBe('guard');
    expect(pickSubject(shot, [v('lead', 0.3), v('guard', 0.5, { headOccluded: true })])?.cast).toBe('lead');
    expect(pickSubject(shot, [v('tech', 0.9)])).toBeUndefined();
  });
});
