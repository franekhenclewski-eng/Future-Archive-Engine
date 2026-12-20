// Character detail engine (Stage III Part V, §3; global stage 4): dependency graph and detail classes, screen-space LOD
// with hysteresis/hold/prewarm/crossfade, the content-keyed cache, and whole-shot planning with the §3.6 scenarios
// (helmet, visor states, hood, gloves, boots, clothing, partial equipment, temporary occluder, dolly, turn, equipment
// removal, one-frame visibility flips, cached vs uncached). The rig is the CC0 MakeHuman fixture of
// tests/fixtures/motion.
import { describe, expect, it } from 'vitest';
import { fixtureSkeleton } from './motion-fixture.js';
import { restPose, worldTransforms } from '../src/engines/motion/skeleton.js';
import { qAxisAngle } from '../src/engines/motion/math.js';
import { stableJson } from '../src/core/generation/artifact.js';
import {
  DETAIL_CLASSES,
  type ComponentPlan,
  type ComponentVisibility,
  type DependencyEdge,
  type DetailCamera,
  type DetailComponent,
  type Relevance,
  type RigidFrame,
  type V3,
  type VisibilityState,
} from '../src/engines/character-detail/contracts.js';
import { DEFAULT_DEPENDENCIES, parseNode, planDetail, simNode, validateGraph } from '../src/engines/character-detail/dependency.js';
import {
  fillShortRuns,
  levelForPx,
  levelRank,
  lodAt,
  lodSchedule,
  lodTransitions,
  LOD_BASIS,
  LOD_DEFAULTS,
  LOD_THRESHOLDS,
  PX_PER_FEATURE,
  resolveLodOptions,
  type LodFrameInput,
} from '../src/engines/character-detail/lod.js';
import { DetailCache, detailKey } from '../src/engines/character-detail/cache.js';
import { cameraAt, itemsAt, jawAt, occludersAt, planDigest, planShot, type DetailShot, type ShotPlan } from '../src/engines/character-detail/shot.js';
import { SIMULATED_COMPONENTS } from '../src/engines/character-detail/dependency.js';
import { framesFromWorld } from '../src/engines/character-detail/visibility.js';

// ---------------------------------------------------------------------------------------------------------------
// helpers

const NONE: Relevance = { shadow: false, reflection: false, simulation: false, future: false };
const vis = (component: DetailComponent, state: VisibilityState, screenPx = 200, relevance: Partial<Relevance> = {}): ComponentVisibility => ({
  component,
  state,
  visibleFraction: ['visible', 'partial', 'through-transparent'].includes(state) ? 1 : 0,
  screenPx,
  transmission: 1,
  relevance: { ...NONE, ...relevance },
  reasons: [],
});
const planOf = (ps: readonly ComponentPlan[], c: DetailComponent) => ps.find((p) => p.component === c)!;

/** deterministic pseudo-random numbers (LCG) */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

const { skel } = fixtureSkeleton();
const BONES: Record<string, RigidFrame> = framesFromWorld(skel.bones, worldTransforms(skel, restPose(skel)));
const HEAD = BONES.head.origin;
const at = (o: readonly number[]): V3 => [HEAD[0] + o[0], HEAD[1] + o[1], HEAD[2] + o[2]];
const cam = (offset: readonly number[], target: readonly number[] = [0, 0, 0.04]): DetailCamera => ({ position: at(offset), target: at(target), fovYDeg: 40, width: 1080, height: 1920 });
const FRONT = cam([0, -0.7, 0.04]);
const WIDE = cam([0, -3.5, -0.6], [0, 0, -0.7]);
const EYES_MID = at([0, -0.08, 0.04]);

/** the plans of one component over the shot */
const track = (p: ShotPlan, c: DetailComponent) => {
  const i = p.components.indexOf(c);
  expect(i, `${c} in the shot`).toBeGreaterThanOrEqual(0);
  return p.plans.map((fr) => {
    expect(fr[i].component).toBe(c);
    return fr[i];
  });
};
const stateTrack = (p: ShotPlan, c: DetailComponent) => p.visibility.map((fr) => fr[p.components.indexOf(c)].state);
const runs = (xs: readonly string[]) => xs.reduce<string[]>((o, x, i) => (i && xs[i - 1] === x ? o : [...o, `${i}:${x}`]), []);

/**
 * The plan's own rules, checked on every component-frame: a component drawn at L0–L2 is render-visible, kept loaded
 * and (when simulated) simulated; a hidden-unnecessary one is not drawn, simulated or kept.
 */
const planConsistent = (p: ShotPlan): string[] => {
  const bad: string[] = [];
  p.plans.forEach((fr, f) =>
    fr.forEach((x) => {
      const drawn = ['L0', 'L1', 'L2'].includes(x.render);
      if (drawn && x.class !== 'render-visible') bad.push(`${f} ${x.component}: drawn at ${x.render} as ${x.class}`);
      if (drawn && !x.retain) bad.push(`${f} ${x.component}: drawn at ${x.render} with retain false`);
      if (drawn && SIMULATED_COMPONENTS.includes(x.component) && !x.simulate) bad.push(`${f} ${x.component}: drawn without its simulation`);
      if (x.class === 'hidden-unnecessary' && (x.render !== 'off' || x.simulate || x.retain)) bad.push(`${f} ${x.component}: hidden-unnecessary but ${x.render}/${x.simulate}/${x.retain}`);
    }),
  );
  return bad;
};

// ---------------------------------------------------------------------------------------------------------------

describe('dependency graph', () => {
  it('the default graph is valid and its evaluation order respects every ordering edge', () => {
    const order = validateGraph(DEFAULT_DEPENDENCIES);
    for (const e of DEFAULT_DEPENDENCIES)
      if (['render-input', 'simulation-input', 'collider'].includes(e.kind)) expect(order.indexOf(e.from), `${e.from} before ${e.to}`).toBeLessThan(order.indexOf(e.to));
  });

  it('a cycle in the evaluation order throws and names it; shadow and occlusion loops are allowed', () => {
    const cyc: DependencyEdge[] = [...DEFAULT_DEPENDENCIES, { from: 'hair', to: 'scalp', kind: 'render-input' }];
    expect(() => validateGraph(cyc)).toThrow(/cycle in the evaluation order: .*(hair → scalp|scalp → hair)/);
    expect(() => planDetail([vis('hair', 'visible')], cyc)).toThrow(/cycle/);
    const loops: DependencyEdge[] = [
      { from: 'eyes', to: 'eyelashes', kind: 'shadow' },
      { from: 'eyelashes', to: 'eyes', kind: 'shadow' },
      { from: 'teeth', to: 'tongue', kind: 'occludes' },
      { from: 'tongue', to: 'teeth', kind: 'occludes' },
    ];
    expect(() => validateGraph(loops)).not.toThrow();
  });

  it('unknown nodes, self edges and simulations of unsimulated components are refused', () => {
    expect(() => validateGraph([{ from: 'beard', to: 'face-skin', kind: 'render-input' }])).toThrow(/unknown node "beard"/);
    expect(() => validateGraph([{ from: 'eyes', to: 'eyes', kind: 'shadow' }])).toThrow(/self edge/);
    expect(() => parseNode('eyes:simulation')).toThrow(/no simulation node/);
    expect(parseNode(simNode('hair'))).toEqual({ name: 'hair:simulation', component: 'hair', simulation: true });
  });

  it('every component gets exactly one of the six classes, each reachable', () => {
    const v = [
      vis('eyes', 'visible', 200),
      vis('hair', 'visible', 300),
      vis('ears', 'back-facing'),
      vis('teeth', 'occluded', 200, { future: true }),
      vis('tongue', 'occluded'),
      vis('equipment', 'off-screen', 0, { shadow: true }),
      vis('clothing', 'contained'),
    ];
    const plans = planDetail(v, DEFAULT_DEPENDENCIES, { simulate: ['clothing'] });
    expect(plans.map((p) => p.component)).toEqual(['eyes', 'teeth', 'tongue', 'hair', 'ears', 'clothing', 'equipment']);
    for (const p of plans) expect(DETAIL_CLASSES).toContain(p.class);
    const cls = Object.fromEntries(plans.map((p) => [p.component, p.class]));
    expect(cls).toEqual({
      eyes: 'render-visible',
      hair: 'render-visible',
      ears: 'collision', // a collider of the hair simulation (the hair is drawn, so it is simulated)
      teeth: 'retained-source', // visible within the prewarm window
      tongue: 'hidden-unnecessary',
      equipment: 'low-detail-proxy', // casts a shadow on something visible
      clothing: 'hidden-simulation-relevant', // its state is carried into a later reveal
    });
    expect(new Set(Object.values(cls))).toEqual(new Set(DETAIL_CLASSES));
    // render and simulation detail are separate decisions
    expect(planOf(plans, 'eyes')).toMatchObject({ render: 'L0', simulate: false, retain: true });
    expect(planOf(plans, 'hair')).toMatchObject({ render: 'L1', simulate: true });
    expect(planOf(plans, 'clothing')).toMatchObject({ render: 'off', simulate: true, retain: true });
    expect(planOf(plans, 'equipment')).toMatchObject({ render: 'L3', simulate: false });
    expect(planOf(plans, 'teeth')).toMatchObject({ render: 'off', retain: true, prewarm: true });
    expect(planOf(plans, 'ears')).toMatchObject({ render: 'off', collision: true });
    expect(planOf(plans, 'tongue')).toMatchObject({ render: 'off', simulate: false, collision: false, retain: false });
  });

  it('needs propagate along edges, through several hops', () => {
    const graph: DependencyEdge[] = [
      { from: simNode('hair'), to: 'hair', kind: 'render-input' },
      { from: simNode('clothing'), to: simNode('hair'), kind: 'simulation-input' },
      { from: 'body-skin', to: simNode('clothing'), kind: 'collider' },
    ];
    const v = [vis('hair', 'visible'), vis('clothing', 'occluded'), vis('body-skin', 'occluded')];
    const ps = planDetail(v, graph);
    expect(planOf(ps, 'clothing')).toMatchObject({ class: 'hidden-simulation-relevant', simulate: true });
    expect(planOf(ps, 'clothing').reasons.join(' ')).toMatch(/input of hair:simulation/);
    expect(planOf(ps, 'body-skin')).toMatchObject({ class: 'collision', collision: true });
    expect(planOf(ps, 'body-skin').reasons.join(' ')).toMatch(/collider of clothing:simulation/);
    // without the middle edge nothing reaches the body
    const cut = planDetail(v, [graph[0], graph[2]]);
    expect(planOf(cut, 'clothing').class).toBe('hidden-unnecessary');
    expect(planOf(cut, 'body-skin').class).toBe('hidden-unnecessary');
  });

  it('a hidden render input is kept as an undrawn proxy; a contained component casts no shadow', () => {
    const ps = planDetail([vis('eyelashes', 'visible'), vis('eyes', 'occluded'), vis('face-skin', 'visible')]);
    expect(planOf(ps, 'eyes')).toMatchObject({ class: 'low-detail-proxy', render: 'off' });
    expect(planOf(ps, 'eyes').reasons.join(' ')).toMatch(/input of eyelashes/);
    const helmet = planDetail([vis('face-skin', 'visible'), vis('hair', 'contained'), vis('equipment', 'visible')]);
    expect(planOf(helmet, 'hair')).toMatchObject({ class: 'hidden-unnecessary', render: 'off', simulate: false });
    const back = planDetail([vis('face-skin', 'visible'), vis('hair', 'back-facing')]);
    expect(planOf(back, 'hair')).toMatchObject({ class: 'low-detail-proxy', render: 'L3' });
  });

  it('a sealed component (enclosed: under an opaque non-containing cover, behind closed lips) takes no shadow or occlusion proxy', () => {
    // the balaclava case of the review: hair occluded and sealed under a garment over scalp and hairline
    const sealed = planDetail([vis('face-skin', 'visible'), { ...vis('hair', 'occluded'), enclosed: true }, vis('ears', 'visible')]);
    expect(planOf(sealed, 'hair')).toMatchObject({ class: 'hidden-unnecessary', render: 'off' });
    const teeth = planDetail([vis('face-skin', 'visible'), { ...vis('teeth', 'occluded'), enclosed: true }]);
    expect(planOf(teeth, 'teeth').render).toBe('off');
    // the same hair merely occluded (not sealed) still casts its shadow through a proxy
    const open = planDetail([vis('face-skin', 'visible'), vis('hair', 'occluded'), vis('ears', 'visible')]);
    expect(planOf(open, 'hair')).toMatchObject({ class: 'low-detail-proxy', render: 'L3' });
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe('LOD thresholds', () => {
  it('follow from the feature sizes: px = 2 · diameter / feature, strictly decreasing', () => {
    for (const [c, b] of Object.entries(LOD_BASIS) as Array<[DetailComponent, (typeof LOD_BASIS)[DetailComponent]]>) {
      const t = LOD_THRESHOLDS[c];
      expect(t, c).toEqual(b.features.map((f) => Math.round((PX_PER_FEATURE * b.diameter) / f)));
      expect(t[0], c).toBeGreaterThan(t[1]);
      expect(t[1], c).toBeGreaterThan(t[2]);
      expect(t[2], c).toBeGreaterThan(0);
    }
    expect(LOD_THRESHOLDS.eyes).toEqual([152, 25, 7]);
    expect(levelForPx('eyes', 152)).toBe('L0');
    expect(levelForPx('eyes', 151.9)).toBe('L1');
    expect(levelForPx('eyes', 7)).toBe('L2');
    expect(levelForPx('eyes', 6.9)).toBe('L3');
  });
});

describe('LOD schedule', () => {
  const visible = (px: number): LodFrameInput => ({ screenPx: px, state: 'visible', relevance: NONE });

  it('is a pure function of the shot: random access gives the sequential schedule', () => {
    const r = rng(7);
    let px = 30;
    const input: LodFrameInput[] = Array.from({ length: 240 }, () => {
      px = Math.max(0.5, px * (0.85 + 0.3 * r()));
      const u = r();
      return { screenPx: px, state: u < 0.1 ? 'occluded' : u < 0.15 ? 'back-facing' : 'visible', relevance: { ...NONE, shadow: u < 0.03 } };
    });
    const seq = lodSchedule('eyes', input);
    // an independent reference: a plain sequential evaluation, frame by frame, of the same definition is not
    // available (the hold looks ahead), so check what random access must guarantee: any order, any number of reads,
    // the same frames; and the schedule of a shot is not changed by reading parts of other shots in between
    const order = Array.from({ length: 240 }, (_, i) => i).sort(() => r() - 0.5);
    for (const f of order.slice(0, 40)) {
      expect(lodAt('eyes', input, f), `frame ${f}`).toEqual(seq[f]);
      lodAt('eyes', input.slice(0, 1 + (f % 50)), f % (1 + (f % 50)));
    }
    const copy = input.map((x) => ({ ...x }));
    for (let f = 239; f >= 200; f--) expect(lodAt('eyes', copy, f)).toEqual(seq[f]);
    expect(lodSchedule('eyes', input)).toEqual(seq);
    expect(lodTransitions(seq).maxStep).toBeLessThanOrEqual(1);
  });

  it('lodAt keeps no hidden state: a changed input is always seen, and a caller cannot alter later results', () => {
    const input: LodFrameInput[] = Array.from({ length: 40 }, () => visible(400));
    expect(lodAt('eyes', input, 30).level).not.toBe('off');
    for (let f = 10; f < 40; f++) input[f] = { screenPx: 400, state: 'off-screen', relevance: NONE };
    expect(lodAt('eyes', input, 30)).toEqual(lodSchedule('eyes', input)[30]);
    expect(lodAt('eyes', input, 30).level).toBe('off');
    input.push(visible(400));
    expect(lodAt('eyes', input, 40)).toEqual(lodSchedule('eyes', input)[40]);
    const got = lodAt('eyes', input, 5);
    got.level = 'L3';
    expect(lodAt('eyes', input, 5).level).toBe(lodSchedule('eyes', input)[5].level);
  });

  it('options: undefined is the default (never NaN or a frozen band); invalid values throw', () => {
    const input: LodFrameInput[] = Array.from({ length: 60 }, (_, f) => (f < 30 ? visible(400) : { screenPx: 400, state: 'occluded', relevance: NONE }));
    const ref = lodSchedule('face-skin', input);
    for (const k of ['holdFrames', 'crossfadeFrames', 'hysteresis', 'prewarmFrames', 'thresholds'] as const) {
      const s = lodSchedule('face-skin', input, { [k]: undefined });
      expect(s, k).toEqual(ref);
      expect(s.every((x) => Number.isFinite(x.blend))).toBe(true);
      expect(lodAt('face-skin', input, 45, { [k]: undefined }), k).toEqual(ref[45]);
    }
    expect(resolveLodOptions({ holdFrames: undefined })).toEqual(LOD_DEFAULTS);
    for (const bad of [
      { holdFrames: 2.5 },
      { holdFrames: Number.NaN },
      { crossfadeFrames: 0 },
      { prewarmFrames: -1 },
      { hysteresis: Number.NaN },
      { thresholds: [10, 20, 5] as [number, number, number] },
      { bogus: 1 } as never,
    ])
      expect(() => lodSchedule('eyes', [visible(1)], bad), JSON.stringify(bad)).toThrow(/invalid options/);
    expect(() => lodSchedule('eyes', [visible(Number.NaN)])).toThrow(/screen size/);
  });

  it('an item put on mid-shot gets the level of the same item worn from frame 0 (the band restarts after absent frames)', () => {
    const T0 = LOD_THRESHOLDS.equipment[0];
    const px = T0 * 1.08; // inside the hysteresis band above the L0 threshold
    const worn = lodSchedule(
      'equipment',
      Array.from({ length: 40 }, () => visible(px)),
    );
    const putOn = lodSchedule(
      'equipment',
      Array.from({ length: 40 }, (_, f): LodFrameInput => (f < 10 ? { screenPx: 0, state: 'off-screen', relevance: NONE, absent: true } : visible(px))),
    );
    for (let f = 10; f < 40; f++) expect(putOn[f].level, `frame ${f}`).toBe(worn[f].level);
    expect(putOn[20].level).toBe('L0');
  });

  it('changes one level at a time, each change crossfaded over the crossfade window', () => {
    // a fast push-in: 2 px to 3000 px in 40 frames (eyes L3 → L0)
    const input = Array.from({ length: 80 }, (_, f) => visible(2 * Math.pow(1500, Math.min(1, f / 40))));
    const s = lodSchedule('eyes', input);
    expect(s[0].level).toBe('L3');
    expect(s[79].level).toBe('L0');
    const t = lodTransitions(s);
    expect(t.maxStep).toBe(1);
    expect(t.changes).toBe(3);
    for (let f = 1; f < s.length; f++)
      if (s[f].level !== s[f - 1].level) {
        expect(s[f].blend).toBeCloseTo(1 / LOD_DEFAULTS.crossfadeFrames, 12);
        for (let k = 1; k < LOD_DEFAULTS.crossfadeFrames; k++) expect(s[f + k].level).toBe(s[f].level);
        expect(s[f + LOD_DEFAULTS.crossfadeFrames - 1].blend).toBe(1);
      }
  });

  it('hysteresis: a screen size hovering around a threshold does not toggle the level', () => {
    const T1 = LOD_THRESHOLDS.eyes[1];
    const input = Array.from({ length: 120 }, (_, f) => visible(T1 * (f % 2 ? 1.1 : 0.9)));
    const s = lodSchedule('eyes', input);
    expect(lodTransitions(s).changes).toBe(0);
    // a slow rise switches only past the upper band edge (T · 1.15)
    const rise = Array.from({ length: 100 }, (_, f) => visible(T1 * (0.8 + f * 0.005)));
    const r = lodSchedule('eyes', rise);
    const first = r.findIndex((x) => x.target === 'L1');
    expect(rise[first].screenPx).toBeGreaterThan(T1 * (1 + LOD_DEFAULTS.hysteresis));
    expect(rise[first - 1].screenPx).toBeLessThanOrEqual(T1 * (1 + LOD_DEFAULTS.hysteresis));
  });

  it('adjacent-frame visibility flips cause no flicker: a dip shorter than the hold keeps the level, a longer one drops at once', () => {
    const flips = Array.from({ length: 120 }, (_, f): LodFrameInput => ({ screenPx: 400, state: f % 10 === 5 ? 'occluded' : 'visible', relevance: NONE }));
    const s = lodSchedule('face-skin', flips);
    expect(lodTransitions(s).changes).toBe(0);
    expect(new Set(s.map((x) => x.level))).toEqual(new Set(['L1']));
    // hidden for holdFrames − 1 frames: kept; for holdFrames frames or more: dropped from the first hidden frame (the
    // schedule sees the whole shot, so nothing hidden is drawn for long hides)
    const gap = (n: number) =>
      lodSchedule(
        'face-skin',
        Array.from({ length: 60 }, (_, f): LodFrameInput => ({ screenPx: 400, state: f >= 20 && f < 20 + n ? 'occluded' : 'visible', relevance: NONE })),
      );
    expect(lodTransitions(gap(LOD_DEFAULTS.holdFrames - 1)).changes).toBe(0);
    for (const n of [LOD_DEFAULTS.holdFrames, LOD_DEFAULTS.holdFrames + 4]) {
      const dropped = gap(n);
      expect(dropped[19].level).toBe('L1');
      for (let f = 20; f < 20 + n; f++) expect(dropped[f].level, `n ${n} frame ${f}`).toBe('off');
    }
  });

  it('a dip is treated the same wherever it falls: at the first frame, mid-shot and at the last frame', () => {
    const N = 60;
    for (let len = 1; len < LOD_DEFAULTS.holdFrames; len++)
      for (const start of [0, 30, N - len]) {
        const s = lodSchedule(
          'face-skin',
          Array.from({ length: N }, (_, f): LodFrameInput => ({ screenPx: 400, state: f >= start && f < start + len ? 'occluded' : 'visible', relevance: NONE })),
        );
        expect(lodTransitions(s).changes, `dip of ${len} at ${start}`).toBe(0);
      }
    // and the generic debounce is symmetric in time
    const seq = [3, 0, 0, 3, 3, 0, 0, 0, 0, 3, 1, 0];
    const hard = seq.map(() => false);
    // pass 1 fills the 3s (the one at frame 9 with the coarser neighbour, 1); pass 2 then fills the two-frame run of 1s
    expect(fillShortRuns(seq, hard, 3, (x) => x)).toEqual(seq.map(() => 0));
    expect(fillShortRuns([0, 3, 3, 3, 0], [false, false, false, false, false], 3, (x) => x)).toEqual([0, 3, 3, 3, 0]);
    expect(fillShortRuns([...seq].reverse(), hard, 3, (x) => x)).toEqual(fillShortRuns(seq, hard, 3, (x) => x).reverse());
    // a hard frame ends runs and is never changed
    expect(fillShortRuns([0, 3, 3, 0], [false, true, false, false], 3, (x) => x)).toEqual([0, 3, 0, 0]);
  });

  it('sealed frames are never held: a component sealed by a lowered visor or closed lips is dropped at once', () => {
    const input = Array.from({ length: 40 }, (_, f): LodFrameInput => (f < 20 ? visible(400) : { screenPx: 400, state: 'occluded', relevance: NONE, sealed: true }));
    const s = lodSchedule('teeth', input);
    expect(s[19].level).not.toBe('off');
    for (let f = 20; f < 40; f++) expect(s[f].level).toBe('off');
    // a one-frame seal is certain too: dropped for that frame only
    const one = lodSchedule(
      'teeth',
      Array.from({ length: 20 }, (_, f): LodFrameInput => (f === 10 ? { screenPx: 400, state: 'occluded', relevance: NONE, sealed: true } : visible(400))),
    );
    expect(one[10].level).toBe('off');
    expect(one[9].level).toBe(one[11].level);
  });

  it('prewarms a level ahead of its first frame and draws nothing before it is needed', () => {
    const input = Array.from({ length: 60 }, (_, f): LodFrameInput => (f < 30 ? { screenPx: 200, state: 'back-facing', relevance: NONE } : visible(200)));
    const s = lodSchedule('eyes', input);
    for (let f = 0; f < 30; f++) {
      expect(s[f].level, `frame ${f}`).toBe('off');
      expect(s[f].prewarm, `frame ${f}`).toBe(f >= 30 - LOD_DEFAULTS.prewarmFrames);
    }
    expect(s[30]).toEqual({ level: 'L0', blend: 1, prewarm: false, target: 'L0' });
  });

  it('a component that stops existing is dropped at once (no hold); bad options and frames throw', () => {
    const input = Array.from({ length: 20 }, (_, f): LodFrameInput => (f < 10 ? visible(200) : { screenPx: 0, state: 'off-screen', relevance: NONE, absent: true }));
    const s = lodSchedule('equipment', input);
    expect(s[9].level).not.toBe('off');
    expect(s[10].level).toBe('off');
    expect(() => lodSchedule('eyes', [visible(1)], { holdFrames: 0 })).toThrow(/invalid options/);
    expect(() => lodSchedule('eyes', [visible(1)], { hysteresis: 1 })).toThrow(/invalid options/);
    expect(() => lodAt('eyes', [visible(1)], 1)).toThrow(/outside the shot/);
    expect(levelRank('off')).toBe(4);
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe('cache', () => {
  const base = { kind: 'visibility', component: 'eyes', level: 'L1', inputs: { camera: { position: [0, -1, 1.6], fov: 40 }, jaw: 3, items: [{ id: 'h', kind: 'helmet' }] } };

  it('a key is the sha256 of every input: each single change changes it, key order does not', () => {
    const k = detailKey(base);
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(detailKey(structuredClone(base))).toBe(k);
    const variants = [
      { ...base, kind: 'plan' },
      { ...base, component: 'hair' },
      { ...base, level: 'L2' },
      { ...base, engine: '9.9.9' },
      { ...base, inputs: { ...base.inputs, jaw: 3.0001 } },
      { ...base, inputs: { ...base.inputs, camera: { ...base.inputs.camera, fov: 41 } } },
      { ...base, inputs: { ...base.inputs, items: [{ id: 'h', kind: 'hood' }] } },
      { ...base, inputs: { ...base.inputs, items: [] } },
      { kind: base.kind, inputs: base.inputs },
    ];
    const keys = variants.map(detailKey);
    for (const v of keys) expect(v).not.toBe(k);
    expect(new Set(keys).size).toBe(keys.length);
    // the same content in another key order
    const reordered = { inputs: { items: [{ kind: 'helmet', id: 'h' }], jaw: 3, camera: { fov: 40, position: [0, -1, 1.6] } }, level: 'L1', component: 'eyes', kind: 'visibility' };
    expect(detailKey(reordered)).toBe(k);
  });

  it('get/set/getOrCompute/invalidate/clear keep honest statistics; eviction is insertion-ordered', () => {
    const c = new DetailCache<number>({ maxEntries: 2 });
    let evals = 0;
    const compute = (v: number) => () => {
      evals++;
      return v;
    };
    expect(c.get('a')).toBeUndefined();
    expect(c.getOrCompute('a', compute(1))).toBe(1);
    expect(c.getOrCompute('a', compute(99))).toBe(1);
    expect(evals).toBe(1);
    c.set('b', 2);
    c.set('c', 3); // evicts a
    expect(c.has('a')).toBe(false);
    expect(c.get('b')).toBe(2);
    expect(c.invalidate('b')).toBe(1);
    expect(c.invalidate((_, v) => v === 3)).toBe(1);
    c.set('d', 4);
    c.clear();
    expect(c.stats()).toMatchObject({ hits: 2, misses: 2, evaluationsAvoided: 1, entries: 0, invalidations: 3, evictions: 1 });
    expect(() => new DetailCache({ maxEntries: 0 })).toThrow(/maxEntries/);
  });
});

// ---------------------------------------------------------------------------------------------------------------

const baseShot = (over: Partial<DetailShot>): DetailShot => ({ id: 'shot', frames: 24, camera: FRONT, bones: BONES, hair: { style: 'short' }, ...over });

describe('shot planning: §3.6 scenarios on the rig', () => {
  it('helmet fully covering (opaque visor): face, eyes, mouth and hair are neither drawn nor simulated', () => {
    const p = planShot(baseShot({ items: [{ id: 'h', kind: 'helmet', visor: 'opaque' }] }));
    for (const c of ['face-skin', 'eyes', 'eyelashes', 'eyebrows', 'teeth', 'tongue', 'oral-cavity', 'hair', 'scalp', 'ears'] as const) {
      expect(new Set(stateTrack(p, c)), c).toEqual(new Set(['contained']));
      for (const x of track(p, c)) expect(x, c).toMatchObject({ class: 'hidden-unnecessary', render: 'off', simulate: false, retain: false });
    }
    expect(track(p, 'equipment').every((x) => x.class === 'render-visible')).toBe(true);
    expect(p.stats.plan.cost).toBeLessThan(p.stats.reduced.cost);
    expect(p.stats.workAvoided.simulationFramesSkipped).toBe(24); // the hair simulation
  });

  it('transparent visor: eyes and the fringe are drawn through it with the visor transmission', () => {
    const p = planShot(baseShot({ items: [{ id: 'h', kind: 'helmet', visor: 'clear', transmission: 0.25 }] }));
    const i = p.components.indexOf('eyes');
    for (const fr of p.visibility) expect(fr[i]).toMatchObject({ state: 'through-transparent', transmission: 0.25 });
    expect(track(p, 'eyes').every((x) => x.class === 'render-visible' && x.render !== 'off')).toBe(true);
    expect(new Set(stateTrack(p, 'hair'))).toEqual(new Set(['through-transparent']));
    expect(track(p, 'hair').every((x) => x.simulate)).toBe(true);
  });

  it('open visor: eyes seen directly, hair enclosed by the shell', () => {
    const p = planShot(baseShot({ items: [{ id: 'h', kind: 'helmet', visor: 'open' }] }));
    expect(new Set(stateTrack(p, 'eyes'))).toEqual(new Set(['visible']));
    expect(new Set(stateTrack(p, 'hair'))).toEqual(new Set(['contained']));
    expect(track(p, 'hair').every((x) => x.class === 'hidden-unnecessary' && !x.simulate)).toBe(true);
  });

  it('hood: hair and ears enclosed, face drawn', () => {
    const p = planShot(baseShot({ items: [{ id: 'hd', kind: 'hood' }] }));
    for (const c of ['hair', 'ears'] as const) expect(new Set(stateTrack(p, c)), c).toEqual(new Set(['contained']));
    expect(track(p, 'face-skin').every((x) => x.class === 'render-visible')).toBe(true);
  });

  it('gloves, boots and clothing: covered body parts are not drawn; hands stay colliders of the garment simulation', () => {
    const suit = { id: 's', kind: 'garment' as const, covers: ['neck', 'shoulders', 'torso', 'upper-arms', 'forearms', 'pelvis', 'thighs', 'shins'] };
    const p = planShot(baseShot({ camera: WIDE, items: [{ id: 'g', kind: 'gloves' }, { id: 'b', kind: 'boots' }, suit] }));
    for (const c of ['hands', 'feet', 'body-skin'] as const) expect(new Set(stateTrack(p, c)), c).toEqual(new Set(['occluded']));
    expect(track(p, 'hands').every((x) => x.class === 'collision' && x.render === 'off' && x.collision)).toBe(true);
    expect(track(p, 'feet').every((x) => x.class === 'hidden-unnecessary')).toBe(true);
    expect(track(p, 'body-skin').every((x) => x.render === 'off' && x.collision)).toBe(true);
    expect(track(p, 'clothing').every((x) => x.class === 'render-visible' && x.simulate)).toBe(true);
    // the same body without the suit shows its skin
    const bare = planShot(baseShot({ camera: WIDE }));
    expect(track(bare, 'body-skin').every((x) => x.class === 'render-visible')).toBe(true);
  });

  it('partial equipment (a mask): the mouth interior stays hidden with the jaw open, the face is partly drawn', () => {
    const p = planShot(baseShot({ items: [{ id: 'm', kind: 'mask' }], jaw: 20 }));
    for (const c of ['teeth', 'tongue', 'oral-cavity'] as const)
      expect(
        track(p, c).every((x) => x.render === 'off'),
        c,
      ).toBe(true);
    expect(new Set(stateTrack(p, 'face-skin'))).toEqual(new Set(['partial']));
    const bare = planShot(baseShot({ jaw: 20 }));
    expect(track(bare, 'teeth').every((x) => x.class === 'render-visible')).toBe(true);
  });

  it('temporary occluder: hidden while it passes (longer than the hold: dropped at once), prewarmed and back without a pop', () => {
    const door = { id: 'door', center: [EYES_MID[0], (EYES_MID[1] + FRONT.position[1]) / 2, EYES_MID[2]] as V3, radius: 0.2, transmission: 0, from: 20, to: 40 };
    const p = planShot(baseShot({ frames: 80, occluders: [door] }));
    const eyes = track(p, 'eyes');
    expect(runs(stateTrack(p, 'eyes'))).toEqual(['0:visible', '20:occluded', '41:visible']);
    for (let f = 20; f <= 40; f++) {
      expect(eyes[f].class).toBe('retained-source');
      expect(eyes[f].render).toBe('off');
      expect(eyes[f].retain).toBe(true);
      expect(eyes[f].prewarm).toBe(f >= 41 - LOD_DEFAULTS.prewarmFrames);
    }
    expect(eyes[41]).toMatchObject({ class: 'render-visible', render: 'L0', blend: 1 });
    // the hair simulation keeps running behind the door (its state is needed when the door has passed)
    expect(
      track(p, 'hair')
        .slice(20, 41)
        .every((x) => x.class === 'hidden-simulation-relevant' && x.simulate),
    ).toBe(true);
    expect(occludersAt(baseShot({ frames: 80, occluders: [door] }), 19)).toEqual([]);
  });

  it('distant → close-up camera move: levels refine one step at a time, each prewarmed', () => {
    const p = planShot(
      baseShot({
        frames: 120,
        camera: {
          keys: [
            { frame: 0, camera: cam([0, -40, 0.04]) },
            { frame: 119, camera: cam([0, -0.45, 0.04]) },
          ],
        },
      }),
    );
    const eyes = track(p, 'eyes');
    expect(eyes[0].render).toBe('L3');
    expect(eyes[119].render).toBe('L0');
    expect(lodTransitions(p.lod.eyes!).maxStep).toBe(1);
    const levels = eyes.map((x) => levelRank(x.render));
    for (let f = 1; f < levels.length; f++) expect(levels[f], `frame ${f}`).toBeLessThanOrEqual(levels[f - 1]); // only finer
    for (let f = 1; f < eyes.length; f++) if (eyes[f].render !== eyes[f - 1].render) expect(eyes[f - 1].prewarm, `prewarm before frame ${f}`).toBe(true);
    expect(p.stats.lod.maxStep).toBe(1);
    expect(
      cameraAt(
        baseShot({
          camera: {
            keys: [
              { frame: 0, camera: cam([0, -2, 0]) },
              { frame: 10, camera: cam([0, -1, 0]) },
            ],
          },
        }),
        5,
      ).position[1],
    ).toBeCloseTo(HEAD[1] - 1.5, 10);
  });

  it('a turn reveals the face: nothing drawn while it faces away, kept loaded and prewarmed before it turns in', () => {
    // the camera orbits from behind the character to its front
    const orbit = Array.from({ length: 90 }, (_, f) => {
      const a = Math.PI * (1 - f / 89);
      return cam([0.7 * Math.sin(a), -0.7 * Math.cos(a), 0.04]);
    });
    const p = planShot(baseShot({ frames: 90, camera: orbit }));
    const states = stateTrack(p, 'eyes');
    const first = states.findIndex((s) => ['visible', 'partial', 'through-transparent'].includes(s));
    expect(first).toBeGreaterThan(20);
    const eyes = track(p, 'eyes');
    for (let f = 0; f < first; f++) {
      expect(eyes[f], `frame ${f}`).toMatchObject({ class: 'retained-source', render: 'off', retain: true });
      expect(eyes[f].prewarm, `frame ${f}`).toBe(f >= first - LOD_DEFAULTS.prewarmFrames);
    }
    expect(eyes[first].class).toBe('render-visible');
    expect(eyes.slice(first).every((x) => x.render !== 'off')).toBe(true);
  });

  it('equipment removal during the shot: the hair goes retained-source → simulated hidden → drawn, prewarmed ahead', () => {
    const shot = baseShot({ frames: 120, items: [{ id: 'h', kind: 'helmet', visor: 'opaque' }], equipment: [{ frame: 60, id: 'h', item: null }] });
    const p = planShot(shot);
    expect(itemsAt(shot, 59).length).toBe(1);
    expect(itemsAt(shot, 60)).toEqual([]);
    const hair = track(p, 'hair');
    const warm = 48;
    expect(runs(hair.map((x) => x.class))).toEqual(['0:retained-source', `${60 - warm}:hidden-simulation-relevant`, '60:render-visible']);
    for (let f = 0; f < 60; f++) {
      expect(hair[f].render).toBe('off');
      expect(hair[f].simulate).toBe(f >= 60 - warm);
      expect(hair[f].prewarm).toBe(f >= 60 - LOD_DEFAULTS.prewarmFrames);
    }
    expect(hair[60]).toMatchObject({ render: 'L0', simulate: true });
    // the removed helmet is not drawn, casts no shadow and collides with nothing once it is gone
    const helmet = track(p, 'equipment');
    expect(helmet[59].class).toBe('render-visible');
    for (let f = 60; f < 120; f++) expect(helmet[f]).toMatchObject({ class: 'hidden-unnecessary', render: 'off', collision: false, simulate: false });
    expect(() => planShot({ ...shot, equipment: [{ frame: 60, id: 'nope', item: null }] })).toThrow(/removes nope, which is not worn/);
    expect(() => planShot({ ...shot, equipment: [{ frame: 120, id: 'h', item: null }] })).toThrow(/outside 0..119/);
  });

  it('equipment put on during the shot is kept loaded and prewarmed before it appears', () => {
    const p = planShot(baseShot({ frames: 60, equipment: [{ frame: 30, id: 'h', item: { id: 'h', kind: 'helmet', visor: 'clear' } }] }));
    const helmet = track(p, 'equipment');
    for (let f = 0; f < 30; f++) {
      expect(helmet[f]).toMatchObject({ class: 'retained-source', render: 'off', retain: true });
      expect(helmet[f].prewarm).toBe(f >= 30 - LOD_DEFAULTS.prewarmFrames);
    }
    expect(helmet[30].class).toBe('render-visible');
    expect(runs(stateTrack(p, 'eyes'))).toEqual(['0:visible', '30:through-transparent']);
  });

  it('the full-detail and reduced baselines run a simulation only while its item is worn (before review: every frame)', () => {
    const jacket = { id: 'j', kind: 'garment' as const, covers: ['torso' as const] };
    const p = planShot(baseShot({ frames: 60, equipment: [{ frame: 30, id: 'j', item: jacket }] }));
    expect(p.components).toContain('clothing');
    // hair on all 60 frames, the jacket's clothing on the 30 it is worn
    expect(p.stats.fullDetail.simulationFrames).toBe(60 + 30);
    expect(p.stats.reduced.simulationFrames).toBe(60 + 30);
    const worn = planShot(baseShot({ frames: 60, items: [jacket] }));
    expect(worn.stats.fullDetail.simulationFrames).toBe(120);
    expect(p.stats.workAvoided.simulationFramesSkipped).toBe(p.stats.fullDetail.simulationFrames - p.stats.plan.simulationFrames);
  });

  it('a one-frame visibility change does not change any level (no LOD flicker), at the first frame, mid-shot and the last frame', () => {
    for (const fr of [0, 30, 59]) {
      const flash = { id: 'flash', center: [EYES_MID[0], (EYES_MID[1] + FRONT.position[1]) / 2, EYES_MID[2]] as V3, radius: 0.2, transmission: 0, from: fr, to: fr };
      const p = planShot(baseShot({ frames: 60, occluders: [flash] }));
      // the reported visibility is the measured one; the plan holds the component as drawn, consistently
      expect(stateTrack(p, 'eyes')[fr], `flash at ${fr}`).toBe('occluded');
      const e = track(p, 'eyes')[fr];
      expect(e, `flash at ${fr}`).toMatchObject({ class: 'render-visible', render: track(p, 'eyes')[fr === 0 ? 1 : fr - 1].render, retain: true });
      expect(e.reasons.join(' ')).toMatch(/held as visible/);
      expect(p.stats.lod.transitions, `flash at ${fr}`).toBe(0);
      expect(planConsistent(p)).toEqual([]);
    }
  });

  it('the plan never contradicts itself while a level is held: a drawn component keeps its simulation, inputs and source', () => {
    const wall = (from: number, to?: number) => ({ id: 'wall', center: at([0, -0.35, 0.04]), radius: 0.3, transmission: 0, from, ...(to !== undefined ? { to } : {}) });
    const shots: DetailShot[] = [
      baseShot({ frames: 60, occluders: [wall(30, 32)] }), // three frames hidden: held
      baseShot({ frames: 60, occluders: [wall(30)] }), // hidden to the end: dropped at once
      baseShot({ frames: 60, items: [{ id: 'h', kind: 'helmet', visor: 'open' }], equipment: [{ frame: 30, id: 'h', item: { id: 'h', kind: 'helmet', visor: 'opaque' } }] }),
      baseShot({ frames: 40, jaw: Array.from({ length: 40 }, (_, f) => (f < 20 ? 20 : 0)) }),
      baseShot({ frames: 40, jaw: Array.from({ length: 40 }, (_, f) => (f % 2 ? 1.5 : 6)) }),
    ];
    for (const sh of shots) expect(planConsistent(planShot(sh)), sh.id).toEqual([]);
    // the short wall: the hair is held as drawn, with its simulation running
    const p = planShot(shots[0]);
    for (let f = 30; f <= 32; f++) {
      expect(stateTrack(p, 'hair')[f]).toBe('occluded');
      expect(track(p, 'hair')[f]).toMatchObject({ class: 'render-visible', simulate: true, retain: true });
    }
    // the long wall: nothing hidden is drawn from the first hidden frame
    const q = planShot(shots[1]);
    for (let f = 30; f < 60; f++) expect(track(q, 'eyes')[f].render, `frame ${f}`).toBe('off');
  });

  it('sealed parts are not held: an opaque visor lowered mid-shot and closing lips drop the hidden parts at once', () => {
    const visor = planShot(baseShot({ frames: 40, items: [{ id: 'h', kind: 'helmet', visor: 'open' }], equipment: [{ frame: 20, id: 'h', item: { id: 'h', kind: 'helmet', visor: 'opaque' } }] }));
    expect(track(visor, 'eyes')[19].render).not.toBe('off');
    for (let f = 20; f < 40; f++) expect(track(visor, 'eyes')[f]).toMatchObject({ render: 'off', class: 'hidden-unnecessary' });
    const lips = planShot(baseShot({ frames: 40, jaw: Array.from({ length: 40 }, (_, f) => (f < 20 ? 20 : 0)) }));
    expect(track(lips, 'teeth')[19].render).not.toBe('off');
    for (let f = 20; f < 40; f++) expect(track(lips, 'teeth')[f], `frame ${f}`).toMatchObject({ render: 'off' });
  });

  it('jaw input is validated like the camera and bones: a short, long or non-finite track throws', () => {
    expect(() => planShot(baseShot({ frames: 20, jaw: Array(10).fill(20) }))).toThrow(/10 jaw values for 20 frames/);
    expect(() => planShot(baseShot({ frames: 2, jaw: [Number.NaN, 0] }))).toThrow(/jaw at frame 0/);
    expect(() => planShot(baseShot({ frames: 2, jaw: Number.POSITIVE_INFINITY }))).toThrow(/jaw/);
    expect(() => jawAt(baseShot({ frames: 3, jaw: [1, 2] }), 0)).toThrow(/2 jaw values/);
    expect(jawAt(baseShot({ frames: 2, jaw: [5, 7] }), 1)).toBe(7);
    expect(() => planShot(baseShot({ options: { lod: { holdFrames: 0 } } }))).toThrow(/invalid options/);
    expect(() => planShot(baseShot({ options: { simWarmupFrames: -1 } }))).toThrow(/simWarmupFrames/);
  });

  it('clothing exists only where a garment is worn', () => {
    expect(planShot(baseShot({ camera: WIDE })).components).not.toContain('clothing');
    const vest = planShot(baseShot({ camera: WIDE, items: [{ id: 'vest', kind: 'garment', covers: ['torso'] }] }));
    expect(vest.components).toContain('clothing');
    expect(vest.visibility[0][vest.components.indexOf('clothing')].reasons.join(' ')).not.toMatch(/leg/);
  });

  it('full detail vs screen-size LOD vs this plan: the plan does the least work', () => {
    const shots = [
      baseShot({ items: [{ id: 'h', kind: 'helmet', visor: 'opaque' }] }),
      baseShot({
        frames: 120,
        camera: {
          keys: [
            { frame: 0, camera: cam([0, -40, 0.04]) },
            { frame: 119, camera: cam([0, -0.45, 0.04]) },
          ],
        },
      }),
      baseShot({ frames: 120, items: [{ id: 'h', kind: 'helmet', visor: 'opaque' }], equipment: [{ frame: 60, id: 'h', item: null }] }),
    ];
    for (const s of shots) {
      const st = planShot(s).stats;
      expect(st.plan.cost).toBeLessThan(st.reduced.cost);
      expect(st.reduced.cost).toBeLessThan(st.fullDetail.cost);
      expect(st.plan.l0).toBeLessThanOrEqual(st.reduced.l0);
      expect(st.workAvoided.costShare).toBeGreaterThan(0);
      expect(st.componentFrames).toBe(st.frames * st.components);
      expect(Object.values(st.byClass).reduce((a, b) => a + b, 0)).toBe(st.componentFrames);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe('shot planning: cache and determinism', () => {
  const dolly = baseShot({
    frames: 60,
    camera: {
      keys: [
        { frame: 0, camera: cam([0, -8, 0.04]) },
        { frame: 59, camera: cam([0, -0.6, 0.04]) },
      ],
    },
    items: [{ id: 'g', kind: 'glasses' }],
    jaw: Array.from({ length: 60 }, (_, f) => (f % 20) * 1.2),
  });

  it('cached and uncached plans are identical; a warm cache replaces every visibility evaluation', () => {
    const uncached = planShot(dolly, new DetailCache());
    expect(uncached.stats.cache).toMatchObject({ hits: 0, misses: 60 });
    const cache = new DetailCache<ComponentVisibility[]>();
    planShot(dolly, cache);
    const cached = planShot(dolly, cache);
    expect(cached.stats.cache).toMatchObject({ hits: 60, misses: 0, evaluationsAvoided: 60 });
    expect(planDigest(cached)).toEqual(planDigest(uncached));
    // a static shot hits its own cache from the second frame
    expect(planShot(baseShot({ frames: 10 })).stats.cache).toMatchObject({ hits: 9, misses: 1 });
    // a changed input misses
    const other = planShot({ ...dolly, items: [] }, cache);
    expect(other.stats.cache.misses).toBe(60);
  });

  it('rebuilding gives the same plan, byte for byte', () => {
    const a = stableJson(planDigest(planShot(dolly)));
    const b = stableJson(planDigest(planShot(structuredClone(dolly))));
    expect(a).toBe(b);
  });

  it('a 300-frame turntable shot with every component: valid plans, single-step LOD, deterministic', () => {
    const N = 300;
    const bones = Array.from({ length: N }, (_, f) => {
      const pose = restPose(skel);
      pose.root = { q: qAxisAngle([0, 0, 1], (2 * Math.PI * f) / N), t: [0, 0, 0] };
      return framesFromWorld(skel.bones, worldTransforms(skel, pose));
    });
    const shot: DetailShot = {
      id: 'turntable-300',
      frames: N,
      camera: {
        keys: [
          { frame: 0, camera: cam([0, -3, -0.3], [0, 0, -0.3]) },
          { frame: N - 1, camera: cam([0, -0.6, 0.04]) },
        ],
      },
      bones,
      hair: { style: 'ponytail' },
      items: [
        { id: 'helmet', kind: 'helmet', visor: 'open' },
        { id: 'glasses', kind: 'glasses' },
        { id: 'gloves', kind: 'gloves' },
        { id: 'suit', kind: 'garment', covers: ['torso', 'upper-arms', 'pelvis', 'thighs'] },
      ],
      equipment: [{ frame: 150, id: 'helmet', item: null }],
      jaw: Array.from({ length: N }, (_, f) => 6 + 6 * Math.sin(f / 5)),
      occluders: [{ id: 'mug', center: at([0, -0.3, 0]), radius: 0.06, transmission: 0, from: 200, to: 230 }],
      lightDirection: [0.3, -0.5, 0.8],
    };
    const t0 = performance.now();
    const p = planShot(shot);
    const ms = performance.now() - t0;
    expect(p.components.length).toBe(16);
    for (const fr of p.plans) {
      expect(fr.length).toBe(16);
      for (const x of fr) {
        expect(DETAIL_CLASSES).toContain(x.class);
        expect(x.blend).toBeGreaterThan(0);
        expect(x.blend).toBeLessThanOrEqual(1);
        if (x.class === 'hidden-unnecessary') expect(x.simulate || x.collision).toBe(false);
      }
    }
    expect(p.stats.lod.maxStep).toBeLessThanOrEqual(1);
    expect(stableJson(planDigest(planShot(shot)))).toBe(stableJson(planDigest(p)));
    // timing is reported, not asserted (machines differ): see the report of this engine
    console.info(`planShot ${N} frames × 16 components: ${ms.toFixed(0)} ms (${(ms / N).toFixed(2)} ms/frame)`);
  });
});
