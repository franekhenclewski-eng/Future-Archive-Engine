/**
 * The pictures of the garment engine (garment/diagnostics.ts, `physics garment … --images`): that they show what was
 * measured, where it is. On the synthetic dressed body, whose geometry is known; no character data.
 */
import { describe, expect, it } from 'vitest';
import {
  SYNTHETIC,
  buildDressedSystem,
  contactMarkers,
  dressedLayers,
  frameOf,
  rasterLayers,
  sideBySide,
  sliceSvg,
  solveDressedPose,
  syntheticDressed,
  type DiagFrame,
  type DiagImage,
  type DiagLayer,
} from '../src/engines/physics/index.js';

const d = syntheticDressed({ arm: false });
const solved = solveDressedPose(d, buildDressedSystem(d), 'bulge');
const at = (im: DiagImage, x: number, y: number) => Array.from(im.data.subarray((y * im.width + x) * 3, (y * im.width + x) * 3 + 3));
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
/** the layer of a pixel: the colour up to its shading */
const shows = (im: DiagImage, x: number, y: number, hex: string) => {
  const [p, c] = [at(im, x, y), rgb(hex)];
  const k = Math.max(...p) / Math.max(...c);
  return k > 0.3 && p.every((v, i) => Math.abs(v - c[i] * k) <= 2);
};
/** a square of side 2 r facing −Y (the camera of the front view), at depth y */
const board = (id: string, colour: string, [x, y, z]: [number, number, number], r: number): DiagLayer => ({
  id,
  colour,
  positions: [x - r, y, z - r, x + r, y, z - r, x + r, y, z + r, x - r, y, z + r],
  tris: [0, 1, 2, 0, 2, 3],
});

describe('layers of a picture', () => {
  it('are the body and the garments from the inside out, then the parts, each with its own colour and the positions given', () => {
    const withPart = { ...d, equipment: { radio: { tris: [[0, 1, 2]], positions: { bulge: [0, 0, 0, 1, 0, 0, 0, 0, 1] } } } };
    const layers = dressedLayers(withPart, 'bulge', { order: ['shirt', 'jacket'], items: solved.positions });
    expect(layers.map((l) => l.id)).toEqual(['body', 'shirt', 'jacket', 'radio']);
    expect(new Set(layers.map((l) => l.colour)).size).toBe(4);
    expect(layers[1].positions).toBe(solved.positions.shirt);
    // as skinned where nothing is given; another order is another colour, not another garment
    expect(dressedLayers(d, 'bulge')[1].positions).toBe(d.items.shirt.positions.bulge);
    expect(dressedLayers(d, 'bulge', { order: ['jacket', 'shirt'] }).map((l) => l.id)).toEqual(['body', 'jacket', 'shirt']);
  });

  it('leave out the skin that a renderer masks, and show it when asked', () => {
    const masked = { ...d, body: { ...d.body, visible: d.body.visible.map((_, v) => v > 100) } };
    const triangles = (skin: 'rendered' | 'all') => dressedLayers(masked, 'bulge', { skin })[0].tris.length / 3;
    expect(triangles('all')).toBe(d.body.tris.length);
    expect(triangles('rendered')).toBe(d.body.tris.filter((t) => t.every((v) => v > 100)).length);
  });
});

describe('a picture', () => {
  const near = board('near', '#ff0000', [0, -0.1, 0], 0.1);
  const far = board('far', '#0000ff', [0.05, 0.1, 0.05], 0.1);
  const frame: DiagFrame = { min: [-0.2, -0.2, -0.2], max: [0.2, 0.2, 0.2] };

  it('has the frame of its layers, and one scale for one frame', () => {
    const f = frameOf([near, far], 0.01);
    [-0.11, -0.11, -0.11].forEach((v, k) => expect(f.min[k]).toBeCloseTo(v, 12));
    [0.16, 0.11, 0.16].forEach((v, k) => expect(f.max[k]).toBeCloseTo(v, 12));
    const a = rasterLayers([near], 'front', frame, 80),
      b = rasterLayers([far], 'front', frame, 80);
    expect([a.width, a.height]).toEqual([b.width, b.height]);
  });

  it('shows the nearest surface, in every view, whatever the order of the layers', () => {
    // 80 px for 0.4 m: 5 mm a pixel; +Z up, and from the front +X to the right
    for (const layers of [
      [near, far],
      [far, near],
    ]) {
      const front = rasterLayers(layers, 'front', frame, 80);
      expect(shows(front, 40, 40, '#ff0000')).toBe(true);
      expect(shows(front, 65, 15, '#0000ff')).toBe(true); // only the far one reaches there: right and up
      expect(at(front, 5, 5)).toEqual(at(front, 5, 75)); // and nothing at the left edge
      // from behind, +X is on the left and the far board is the near one
      const back = rasterLayers(layers, 'back', frame, 80);
      expect(shows(back, 40, 35, '#0000ff')).toBe(true);
      expect(shows(back, 15, 15, '#0000ff')).toBe(true);
      expect(shows(back, 58, 58, '#ff0000')).toBe(true);
    }
  });

  it('marks a defect over everything, also one that is hidden', () => {
    const point: [number, number, number] = [0.05, 0.05, 0.05]; // behind the near board
    const im = rasterLayers([near], 'front', frame, 80, [{ point, colour: '#00ff00' }]);
    expect(at(im, 50, 30)).toEqual([0, 255, 0]);
    expect(shows(im, 45, 30, '#ff0000')).toBe(true);
  });

  it('stands beside another without a scratch', () => {
    const [a, b] = [rasterLayers([near], 'front', frame, 40), rasterLayers([far], 'front', frame, 80)];
    const im = sideBySide([a, b], 6);
    expect([im.width, im.height]).toEqual([a.width + 6 + b.width, 80]);
    for (const [x, y] of [
      [20, 20],
      [3, 37],
    ])
      expect(at(im, x, y)).toEqual(at(a, x, y));
    expect(at(im, a.width + 6 + 65, 15)).toEqual(at(b, 65, 15));
  });
});

describe('markers', () => {
  it('stand where the measurement counted: skin through cloth, and the inner layer through the outer', () => {
    const before = contactMarkers(d, 'bulge', solved.before);
    const { shirt, jacket } = solved.before.items;
    const counted = shirt.pokeThrough.which.length + jacket.pokeThrough.which.length + jacket.layerPoke.shirt.which.length;
    expect(counted).toBeGreaterThan(0);
    expect(before).toHaveLength(counted);
    // the skin pushed out at the front (−Y), the shirt at the back
    const S = d.items.shirt.positions.bulge;
    const layer = before.filter((m) => m.colour !== before[0].colour);
    expect(layer).toHaveLength(jacket.layerPoke.shirt.which.length);
    expect(layer.map((m) => m.point)).toEqual(jacket.layerPoke.shirt.which.map((v) => [S[v * 3], S[v * 3 + 1], S[v * 3 + 2]]));
    for (const m of layer) expect(m.point[1]).toBeGreaterThan(0);
    for (const m of before.filter((x) => !layer.includes(x))) expect(m.point[1]).toBeLessThan(0);
    // and none after the solve, which leaves nothing to count
    expect(contactMarkers(d, 'bulge', solved.after, solved.positions)).toEqual([]);
  });
});

describe('a cross-section', () => {
  const R = SYNTHETIC.torsoRadiusM;
  const svg = sliceSvg(
    'a < b & c',
    [
      { label: 'before', layers: dressedLayers(d, 'bulge') },
      { label: 'after <fit>', layers: dressedLayers(d, 'bulge', { items: solved.positions }) },
    ],
    1.2,
  );
  /** the points of a layer in a panel, in pixels */
  const points = (id: string, panel: number) => {
    const path = [...svg.matchAll(/<path d="([^"]+)"[^>]*><title>([^<]+)<\/title>/g)].filter((m) => m[2] === id)[panel][1];
    return [...path.matchAll(/([\d.]+) ([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])] as const);
  };

  it('is one closed drawing with every layer in both panels, and its words are escaped', () => {
    expect(svg.startsWith('<svg ')).toBe(true);
    expect(svg.trimEnd().endsWith('</svg>')).toBe(true);
    expect(svg).toContain('a &lt; b &amp; c');
    expect(svg).toContain('after &lt;fit>');
    const named = sliceSvg('t', [{ label: 'x', layers: [board('a <b> & c', '#ffffff', [0, 0, 1.2], 0.01)] }], 1.2);
    expect(named).toContain('<title>a &lt;b> &amp; c</title>');
    for (const id of ['body', 'shirt', 'jacket']) for (const panel of [0, 1]) expect(points(id, panel).length).toBeGreaterThan(20);
  });

  // Regression: the front was drawn at the top, which seen from above is a mirror image
  it("is seen from above: the character's front (−Y) is at the bottom, +X on the right", () => {
    // the torso swells at the front by 8 mm and the shirt is pushed out at the back
    const body = points('body', 0);
    const [top, bottom] = [Math.min(...body.map((p) => p[1])), Math.max(...body.map((p) => p[1]))];
    const [left, right] = [Math.min(...body.map((p) => p[0])), Math.max(...body.map((p) => p[0]))];
    const pxPerM = (right - left) / (2 * R);
    const middle = (left + right) / 2;
    expect((bottom - top) / pxPerM).toBeCloseTo(2 * R + 0.008, 2);
    // the widest point lies nearer to the top: what was added is at the bottom
    const widest = body.find((p) => p[0] === right)![1];
    expect((bottom - widest) / pxPerM).toBeGreaterThan(R + 0.006);
    expect((widest - top) / pxPerM).toBeLessThan(R + 0.002);
    // a board on the right of the character's axis is on the right of the picture
    const one = sliceSvg('t', [{ label: 'x', layers: [...dressedLayers(d, 'bulge'), board('mark', '#ffffff', [0.1, 0, 1.2], 0.01)] }], 1.2);
    const mark = one.match(/<path d="M([\d.]+) [^"]*"[^>]*><title>mark</)!;
    expect(Number(mark[1])).toBeGreaterThan(middle);
  });

  it('draws the outer layer outside the inner one only after the solve', () => {
    // at the back (top of the picture) the shirt stood through the jacket
    const top = (id: string, panel: number) => Math.min(...points(id, panel).map((p) => p[1]));
    expect(top('shirt', 0)).toBeLessThan(top('jacket', 0));
    expect(top('jacket', 1)).toBeLessThan(top('shirt', 1));
  });
});
