import { describe, expect, it } from 'vitest';
import {
  IMAGE_LIMITS,
  MASK_CLASSES,
  QUALITY_DISTANCES,
  QUALITY_LIGHTS,
  classifyMask,
  defectsFrom,
  dimensionChecks,
  imageChecks,
  measureShot,
  qualityPlan,
  summarise,
  type AppearanceReportLike,
  type Image,
  type MaskClass,
} from '../src/engines/character/system/visual-quality.js';
import { lensGrammar } from '../src/core/style.js';

const img = (w: number, h: number, px: (i: number) => [number, number, number]): Image => {
  const data = new Uint8Array(w * h * 3);
  for (let i = 0; i < w * h; i++) data.set(px(i), 3 * i);
  return { width: w, height: h, data };
};
const cls = (c: MaskClass) => MASK_CLASSES[c].map((v) => Math.round(v * 255)) as [number, number, number];

// "Part V" in this file is internal Stage 2 Part V (global stage 3), the part that built the visual-quality system.
describe('visual-quality plan', () => {
  it('has the seven distances and six lights of the brief', () => {
    expect(QUALITY_DISTANCES.map((d) => d.id)).toEqual(['full', 'medium', 'upper', 'head', 'hand', 'clothing', 'equipment']);
    expect(QUALITY_LIGHTS.map((l) => l.id)).toEqual(['neutral', 'cinematic', 'side', 'lowkey', 'backlight', 'environment']);
    const p = qualityPlan();
    expect(p.distances).toHaveLength(7);
    expect(p.lights).toHaveLength(6);
    expect(qualityPlan({ distances: ['head'], lights: ['side'] }).distances.map((d) => d.id)).toEqual(['head']);
    expect(() => qualityPlan({ lights: ['sunset'] })).toThrow(/unknown id sunset/);
  });

  it('uses lenses inside the lens grammar of the matching shot size', () => {
    const size: Record<string, string> = { full: 'wide', medium: 'medium', upper: 'medium-close', head: 'close', hand: 'insert', clothing: 'insert', equipment: 'insert' };
    for (const d of QUALITY_DISTANCES) {
      const [lo, hi] = lensGrammar[size[d.id]!]!;
      expect(d.lens, d.id).toBeGreaterThanOrEqual(lo);
      expect(d.lens, d.id).toBeLessThanOrEqual(hi);
    }
  });

  it('the environment light is procedural (no image asset)', () => {
    const env = QUALITY_LIGHTS.find((l) => l.id === 'environment')!;
    expect(env.sky).toBeDefined();
    expect(JSON.stringify(QUALITY_LIGHTS)).not.toMatch(/\.(hdr|exr|png|jpg)/);
  });
});

describe('image measurements', () => {
  it('classifies the mask by nearest class colour; black is background', () => {
    const px: Array<[number, number, number]> = [cls('skin'), cls('garment'), [0, 0, 0], [240, 10, 230]];
    const m = img(4, 1, (i) => px[i]!);
    expect(classifyMask(m)).toEqual(['skin', 'garment', null, 'equipment']);
  });

  it('measures coverage, clipping, crushing and saturation per class', () => {
    // 10×10: left half skin (5 of its 50 pixels white), right half background
    const mask = img(10, 10, (i) => (i % 10 < 5 ? cls('skin') : [0, 0, 0]));
    const render = img(10, 10, (i) => (i % 10 < 5 ? (i < 10 ? [255, 255, 255] : [200, 120, 100]) : [0, 0, 0]));
    const s = measureShot('neutral__head', 'neutral', 'head', render, mask);
    expect(s.classes.skin!.coverage).toBe(0.5);
    expect(s.classes.skin!.clipped).toBe(0.1);
    expect(s.classes.skin!.crushed).toBe(0);
    expect(s.classes.skin!.saturation).toBeGreaterThan(0.4);
    expect(s.subject.coverage).toBe(0.5);
    expect(() =>
      measureShot(
        'x',
        'neutral',
        'head',
        img(2, 2, () => [0, 0, 0]),
        mask,
      ),
    ).toThrow(/differ/);
  });

  it('flags clipped skin only under lights meant to be even or contrasty, and a missing subject', () => {
    const shot = (light: string, distance: string, skin: Partial<{ coverage: number; clipped: number; crushed: number; saturation: number }>, extra = {}) => ({
      name: `${light}__${distance}`,
      light,
      distance,
      classes: {
        skin: { coverage: 0.3, meanLuminance: 0.4, sdLuminance: 0.1, clipped: 0, crushed: 0, saturation: 0.4, ...skin },
        eyes: { coverage: 0.01, meanLuminance: 0.3, sdLuminance: 0, clipped: 0, crushed: 0, saturation: 0.1 },
        ...extra,
      },
      subject: { coverage: 0.4, meanLuminance: 0.4, sdLuminance: 0.1, clipped: 0, crushed: 0, saturation: 0.3 },
    });
    // a back-lit rim may clip: not flagged
    let c = imageChecks([shot('neutral', 'head', {}), shot('backlight', 'head', { clipped: 0.3 })]);
    expect(c.find((x) => x.id === 'skin.clipped')!.status).toBe('pass');
    c = imageChecks([shot('side', 'head', { clipped: IMAGE_LIMITS.skinClipped + 0.01 })]);
    expect(c.find((x) => x.id === 'skin.clipped')!.status).toBe('flag');
    // the head close-up needs skin in a quarter of the frame
    c = imageChecks([shot('neutral', 'head', { coverage: 0.1 })]);
    expect(c.find((x) => x.id === 'framing.head')!.status).toBe('flag');
    expect(c.find((x) => x.id === 'eyes.visible')!.status).toBe('pass');
    // a character without equipment: the equipment framing is not measured (Part V fix), with equipment it is judged
    const eq = (cov: number) => ({ ...shot('neutral', 'equipment', {}), classes: { equipment: { coverage: cov, meanLuminance: 0.3, sdLuminance: 0, clipped: 0, crushed: 0, saturation: 0.1 } } });
    expect(imageChecks([eq(0)], { wearsEquipment: false }).find((x) => x.id === 'framing.equipment')!.status).toBe('not-measured');
    expect(imageChecks([eq(0)], { wearsEquipment: true }).find((x) => x.id === 'framing.equipment')!.status).toBe('flag');
    expect(imageChecks([eq(0.05)], { wearsEquipment: true }).find((x) => x.id === 'framing.equipment')!.status).toBe('pass');
    // a visor over the face (Part V fix): the face flags stay flags, but the defect names the visor, not the framing
    const covered = imageChecks([shot('neutral', 'head', { coverage: 0 })], { faceCoveredBy: 'glass-visor@1.0.0' });
    const head = covered.find((x) => x.id === 'framing.head')!;
    expect(head.status).toBe('flag');
    expect(head.coveredBy).toBe('glass-visor@1.0.0');
    const dv = defectsFrom(covered).find((d) => d.id === 'framing.head')!;
    expect(dv.component).toContain('glass-visor@1.0.0');
    expect(dv.status).toBe('by-design');
    expect(defectsFrom(imageChecks([shot('neutral', 'head', { coverage: 0 })])).find((d) => d.id === 'framing.head')!.component).toBe('quality_views.py framing');
    // an eye flag names the eyes and the framing, not the skin material (Part V fix)
    const eyesDefect = defectsFrom(imageChecks([shot('neutral', 'head', { coverage: 0.3 })]).map((x) => (x.id === 'eyes.visible' ? { ...x, status: 'flag' as const } : x))).find(
      (d) => d.id === 'eyes.visible',
    )!;
    expect(eyesDefect.component).toMatch(/eyes/);
    expect(eyesDefect.component).not.toMatch(/skin material/);
    // grey skin under neutral light
    c = imageChecks([shot('neutral', 'head', { saturation: 0.05 })]);
    expect(c.find((x) => x.id === 'skin.saturation')!.status).toBe('flag');
  });
});

const APP: AppearanceReportLike = {
  items: { suit: { kind: 'garment' }, hair: { kind: 'hair', scalpCoverage: 0.7 }, shoes: { kind: 'shoes' } },
  poses: {
    bind: { suit: { pokeThrough: 0, pokeMaxMm: 0 }, hair: { clippingVertices: 0 }, shoes: { pokeThrough: 0 } },
    stand: {
      suit: {
        pokeThrough: 7,
        pokeMaxMm: 5.6,
        layerPoke: { inner: { pokeThrough: 39, pokeMaxMm: 17.7 } },
        contactInside: { vertices: 12, regions: { 'finger2-1.R': 8, 'upperleg01.R': 4 }, maxDepthMm: 9.1 },
      },
      hair: { clippingVertices: 0 },
      shoes: { pokeThrough: 0 },
    },
  },
  equipment: { radio: { poses: { bind: { penetrating: {} }, stand: { penetrating: {} } } }, light: { poses: { sit: { penetrating: { body: { vertices: 1, maxDepthMm: 10.9 } } } } } },
  expressions: { neutral: { teeth: 0, tongue: 0 } },
  skin: { diffuse: 'skins/x.png', subsurface: { weight: 1 } },
};

describe('dimension checks A–G', () => {
  it('reads the appearance report into objective checks per dimension', () => {
    const c = dimensionChecks(APP);
    const by = (id: string) => c.find((x) => x.id === id)!;
    expect(by('anatomy.C1').status).toBe('not-measured');
    expect(by('face.mouth-closed').status).toBe('pass');
    expect(by('skin.material').status).toBe('pass');
    expect(by('hair.hair.clipping').status).toBe('pass');
    expect(by('hands.contact').status).toBe('flag');
    expect(by('hands.contact').measured).toMatch(/8 hand vertices/);
    expect(by('clothing.suit.poke').measured).toMatch(/7 vertices, up to 5.6 mm \(stand\)/);
    expect(by('clothing.suit.layers').status).toBe('flag');
    expect(by('clothing.shoes.poke').status).toBe('pass');
    expect(by('equipment.radio.penetration').status).toBe('pass');
    expect(by('equipment.light.penetration').measured).toMatch(/10.9 mm into body \(sit\)/);
  });

  it('quotes a hand depth only where all contact vertices of the row are hand vertices (Part V fix)', () => {
    const mixed: AppearanceReportLike = {
      ...APP,
      poses: { walk: { suit: { pokeThrough: 0, contactInside: { vertices: 2, regions: { 'wrist.R': 1, 'lowerleg02.R': 1 }, maxDepthMm: 39.2 } } } },
    };
    const m = dimensionChecks(mixed).find((x) => x.id === 'hands.contact')!;
    expect(m.status).toBe('flag');
    expect(m.measured).toMatch(/^1 hand vertices inside a garment \(walk\); .*not separable/);
    expect(m.measured).not.toMatch(/39\.2/);
    // a row of hand vertices only keeps its depth
    expect(dimensionChecks(APP).find((x) => x.id === 'hands.contact')!.measured).toMatch(/8 hand vertices inside a garment \(stand\)/);
  });

  it('flags teeth against the lips in the neutral face and files it under S3-7 (Part V)', () => {
    const c = dimensionChecks({ ...APP, expressions: { neutral: { teeth: 14, tongue: 0 } } });
    const m = c.find((x) => x.id === 'face.mouth-closed')!;
    expect(m.status).toBe('flag');
    expect(m.measured).toBe('14 teeth or tongue triangles touching the skin');
    const d = defectsFrom(c).find((x) => x.id === 'face.mouth-closed')!;
    expect(d.status).toBe('stage3');
    expect(d.fix).toMatch(/S3-7/);
  });

  it('takes anatomy from the e2e gate when given', () => {
    const c = dimensionChecks(APP, {
      results: [
        { criterion: { id: 'C1', title: '' }, status: 'pass', evidence: ['ok'] },
        { criterion: { id: 'C4', title: '' }, status: 'fail', evidence: ['bad'] },
      ],
    });
    expect(c.find((x) => x.id === 'anatomy.C1')!.status).toBe('pass');
    expect(c.find((x) => x.id === 'anatomy.C4')!.status).toBe('flag');
  });

  it('turns flags into defects with a component, a fix and a status; known Stage III (global stage 4) causes are marked', () => {
    const d = defectsFrom(dimensionChecks(APP));
    const poke = d.find((x) => x.id === 'clothing.suit.poke')!;
    expect(poke.status).toBe('stage3');
    expect(poke.fix).toMatch(/C5_SLEEVE_CONTACT/);
    expect(d.find((x) => x.id === 'equipment.light.penetration')!.status).toBe('stage3');
    expect(d.every((x) => x.regression.length > 0 && x.component.length > 0)).toBe(true);
    // passes and not-measured never become defects
    expect(d.some((x) => x.id === 'anatomy.C1' || x.id === 'skin.material')).toBe(false);
    const s = summarise(dimensionChecks(APP));
    expect(s.F.flags).toBe(2);
    expect(s.A.notMeasured).toBe(2);
  });
});
