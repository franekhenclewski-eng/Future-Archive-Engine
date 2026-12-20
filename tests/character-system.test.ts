import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { characters, identityHash, digitContact } from '../src/engines/character/index.js';
import {
  approvalStatus,
  assetPolicyIssues,
  changedLayers,
  characterGate,
  STAGE1_J,
  COMPONENTS,
  drawSkeletalForm,
  fingerprints,
  FOUNDATION,
  fromLegacy,
  holdIssues,
  legacyIssues,
  parseCharacterSpec,
  PLAUSIBLE,
  proportionIssues,
  proportionMeasures,
  proportions,
  prop,
  propForHeld,
  PROPS,
  resolve,
  shapeContacts,
  shapeSdf,
  siteVerdict,
  toLegacy,
  variantIssues,
  VARIATION_CV,
  type ApprovalRecord,
  type BodyVariation,
  type CharacterSpec,
  type PropDefinition,
} from '../src/engines/character/system/index.js';
import { TABLET_GRIPS } from '../src/engines/character/interaction.js';
import { HeldProp } from '../src/core/schema.js';
import { stableJson } from '../src/engines/character/identity.js';
import crypto from 'node:crypto';

const example = (): CharacterSpec => parseCharacterSpec(JSON.parse(fs.readFileSync('config/characters/example-senior-biotechnologist.json', 'utf8')));
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const errors = (s: CharacterSpec) => resolve(s).issues.filter((i) => i.severity === 'error');

describe('legacy bridge: every library character, unchanged', () => {
  for (const def of Object.values(characters))
    it(`${def.id}: spec round trip is lossless and the legacy identity hash is unchanged`, () => {
      const spec = parseCharacterSpec(fromLegacy(def));
      expect(legacyIssues(spec)).toEqual([]);
      const back = toLegacy(spec);
      expect(JSON.parse(stableJson(back))).toEqual(JSON.parse(stableJson(def)));
      expect(identityHash(back)).toBe(identityHash(def));
      expect(errors(spec)).toEqual([]);
    });

  it('legacy cinematic identities keep their pinned MakeHuman body and split their costume by backend', () => {
    const a = resolve(fromLegacy(characters['researcher-hb04']));
    expect(a.body.skeletalFormSource).toBe('spec');
    expect(a.build.cycles.missing).toEqual([]);
    expect(a.items.find((i) => i.ref === 'sealed-suit@0.2.0')!.backends).toEqual(['cycles']);
    expect(a.face).toEqual({ threejs: 'covered', cycles: 'covered' });
  });
});

describe('human foundation: proportions', () => {
  const measured = JSON.parse(fs.readFileSync('src/engines/character/measurements.json', 'utf8')).characters;
  const ends: Array<[string, number]> = [
    ['researcher-hb04', 0],
    ['operator-ops11', 1],
  ];

  it('the foundation table reproduces the MakeHuman bodies it was calibrated on (P0)', () => {
    for (const [id, form] of ends) {
      const m = measured[id].metres;
      const p = proportions({ height: m.height, build: 0.5, muscularity: 0.5, frame: 0.5, skeletalForm: form });
      for (const [k, v] of [
        [p.heights.shoulder, m.shoulderHeight],
        [p.heights.hip, m.hipHeight],
        [p.heights.knee, m.kneeHeight],
        [p.heights.eye, m.eyeHeight],
        [p.segments.upperArm, m.upperArm],
        [p.segments.forearm, m.forearm],
        [p.segments.hand, m.handMiddle],
        [p.segments.thigh, m.thigh],
        [p.segments.shin, m.shin],
        [p.widths.shoulder, m.shoulderHalfWidth],
        [p.widths.hip, m.hipHalfWidth],
      ] as Array<[number, number]>)
        expect(Math.abs(k - v)).toBeLessThan(0.0015);
    }
  });

  it('every built MakeHuman body measures inside the plausible adult ranges', () => {
    for (const c of Object.values(measured) as Array<{ metres: Record<string, number> }>) {
      const m = c.metres;
      const H = m.height;
      const q = proportionMeasures({
        height: H,
        heights: { eye: m.eyeHeight, chin: H * 0.872, shoulder: m.shoulderHeight, hip: m.hipHeight, knee: m.kneeHeight, ankle: m.ankleHeight },
        segments: { upperArm: m.upperArm, forearm: m.forearm, hand: m.handMiddle, thigh: m.thigh, shin: m.shin, neck: H * 0.872 - m.shoulderHeight, head: H * 0.128, foot: H * 0.15 },
        widths: { shoulder: m.shoulderHalfWidth, hip: m.hipHalfWidth },
      });
      for (const [k, [lo, hi]] of Object.entries(PLAUSIBLE)) {
        const x = q[k as keyof typeof PLAUSIBLE];
        expect(x, k).toBeGreaterThanOrEqual(lo);
        expect(x, k).toBeLessThanOrEqual(hi);
      }
    }
  });

  it('±2.5 SD on any variation axis, at either skeletal form and frame, stays plausible; the chain stays consistent', () => {
    for (const form of [0, 1])
      for (const frame of [0, 1])
        for (const k of Object.keys(VARIATION_CV) as Array<keyof BodyVariation>)
          for (const sd of [-2.5, 2.5]) {
            const variation = { [k]: sd } as BodyVariation;
            const p = proportions({ height: 1.75, build: 0.5, muscularity: 0.5, frame, skeletalForm: form, variation });
            expect(
              proportionIssues(p).filter((i) => i.severity === 'error'),
              `${k} ${sd} form ${form} frame ${frame}`,
            ).toEqual([]);
            expect(Math.abs(p.segments.thigh - (p.heights.hip - p.heights.knee))).toBeLessThan(2e-4);
            expect(Math.abs(p.segments.shin - (p.heights.knee - p.heights.ankle))).toBeLessThan(2e-4);
            expect(p.heights.eye).toBeLessThan(p.height);
            expect(p.heights.chin).toBeGreaterThan(p.heights.shoulder);
          }
  });

  it('flags implausible bodies and rare variation', () => {
    const p = proportions({ height: 1.75, build: 0.5, muscularity: 0.5, frame: 0.5, skeletalForm: 0.5 });
    const broken = { ...p, segments: { ...p.segments, forearm: p.segments.forearm * 1.6 } };
    expect(proportionIssues(broken).map((i) => i.measure)).toContain('forearm');
    expect(proportionIssues(p, { legLength: 2.2 }).map((i) => i.severity)).toEqual(['warning']);
  });

  it('build and muscularity change girth, never lengths', () => {
    const a = proportions({ height: 1.8, build: 0, muscularity: 0, frame: 0.5, skeletalForm: 1 });
    const b = proportions({ height: 1.8, build: 1, muscularity: 1, frame: 0.5, skeletalForm: 1 });
    expect(b.heights).toEqual(a.heights);
    expect(b.segments).toEqual(a.segments);
    expect(b.girth.torso).toBeGreaterThan(a.girth.torso);
    expect(FOUNDATION.hipHeight[1]).toBeGreaterThan(FOUNDATION.hipHeight[0]);
  });
});

describe('generation is deterministic', () => {
  it('the same spec resolves to the same assembly', () => {
    expect(stableJson(resolve(example()))).toBe(stableJson(resolve(example())));
  });

  it('an open skeletal form is drawn from the seed, bimodally', () => {
    expect(drawSkeletalForm(7)).toBe(drawSkeletalForm(7));
    const xs = Array.from({ length: 2000 }, (_, i) => drawSkeletalForm(i));
    const low = xs.filter((x) => x <= 0.45).length / xs.length;
    expect(low).toBeGreaterThan(0.45);
    expect(low).toBeLessThan(0.55);
    expect(xs.filter((x) => x > 0.3 && x < 0.7).length / xs.length).toBeLessThan(0.03);
    const s = example();
    expect(resolve(s).body.skeletalFormSource).toBe('seed');
    s.generation.seed += 1;
    expect(resolve(s).fingerprints.layers.body).not.toBe(resolve(example()).fingerprints.layers.body);
  });
});

describe('layered fingerprints and continuity', () => {
  it('clothing changes the wardrobe and the appearance, never the anatomy or the identity', () => {
    const a = example();
    const b = clone(a);
    b.wardrobe[0].colors!.primary = '#ffffff';
    expect(changedLayers(a, b)).toEqual(['wardrobe']);
    expect(fingerprints(b).identity).toBe(fingerprints(a).identity);
    expect(fingerprints(b).appearance).not.toBe(fingerprints(a).appearance);
  });

  it('equipment and narrative leave the identity alone; narrative leaves the appearance alone', () => {
    const a = example();
    const b = clone(a);
    b.equipment.pop();
    b.narrative.description = 'Rewritten.';
    expect(changedLayers(a, b)).toEqual(['equipment', 'narrative']);
    expect(fingerprints(b).identity).toBe(fingerprints(a).identity);
    const c = clone(a);
    c.narrative.traits = ['impatient'];
    expect(fingerprints(c).appearance).toBe(fingerprints(a).appearance);
  });

  it('a body change is a different identity', () => {
    const a = example();
    const b = clone(a);
    b.body.height = 1.7;
    expect(changedLayers(a, b)).toEqual(['body']);
    expect(fingerprints(b).identity).not.toBe(fingerprints(a).identity);
  });

  it('variants keep the base body and head', () => {
    const base = example();
    const v = clone(base);
    v.identity.variantOf = `${base.identity.id}@${base.identity.version}`;
    v.identity.version = '0.2.0';
    v.wardrobe = v.wardrobe.filter((i) => !i.component.startsWith('headgear-'));
    v.head.face = 'visible';
    expect(variantIssues(base, v).some((m) => m.includes('head'))).toBe(true);
    const w = clone(base);
    w.identity.variantOf = `${base.identity.id}@${base.identity.version}`;
    w.equipment = [];
    expect(variantIssues(base, w)).toEqual([]);
  });

  it('an approval goes stale when a drawn layer or the generator changes, not when the story text does', () => {
    const s = example();
    const f = fingerprints(s);
    const rec: ApprovalRecord = {
      identity: s.identity.id,
      version: s.identity.version,
      appearance: f.appearance,
      layers: f.layers,
      generator: s.generation.generator,
      evidence: 'review sheet',
      approvedBy: 'owner',
      date: '2026-12-06',
    };
    expect(approvalStatus(rec, s).state).toBe('current');
    const story = clone(s);
    story.narrative.setting = 'Orbital station';
    expect(approvalStatus(rec, story).state).toBe('current');
    const g = clone(s);
    g.generation.generator = '1.1.0';
    const st = approvalStatus(rec, g);
    expect(st.state).toBe('changed');
    if (st.state === 'changed') {
      expect(st.generatorChanged).toBe(true);
      expect(st.layers).toEqual(['body', 'head', 'wardrobe', 'equipment']);
    }
  });
});

describe('assembly checks', () => {
  const issueOf = (mut: (s: CharacterSpec) => void) => {
    const s = example();
    mut(s);
    return errors(s).map((i) => `${i.area}: ${i.message}`);
  };

  it('the example character resolves cleanly and is drawable by the existing Three.js runtime', () => {
    expect(errors(example())).toEqual([]);
    expect(legacyIssues(example())).toEqual([]);
    expect(toLegacy(example()).outfit.base).toBe('biosuit');
    expect(resolve(example()).build.cycles.support).toBe('none');
  });

  it('rejects unknown blocks, wrong lists, layer overlaps, socket clashes and bad slots or parameters', () => {
    expect(issueOf((s) => s.wardrobe.push({ component: 'cape@1.0.0' }))).toEqual([expect.stringMatching(/^component: unknown building block cape@1.0.0/)]);
    expect(issueOf((s) => s.wardrobe.push({ component: 'gear-radio@1.0.0' }))[0]).toMatch(/equipment, listed under wardrobe/);
    expect(
      issueOf((s) => s.wardrobe.push({ component: 'outfit-lab-coat@1.0.0', colors: { primary: '#ffffff', secondary: '#eeeeee', accent: '#111111', trousers: '#222222', boots: '#111111' } })).some(
        (m) => m.startsWith('layering:'),
      ),
    ).toBe(true);
    expect(issueOf((s) => s.equipment.push({ component: 'gear-backpack@1.0.0' })).some((m) => m.startsWith('socket:'))).toBe(true);
    expect(issueOf((s) => (s.wardrobe[1].colors = { main: '#000000', cuff: '#111111' }))[0]).toMatch(/no colour slot "cuff"/);
    expect(issueOf((s) => (s.wardrobe[2].params = { visor: 'gold' }))[0]).toMatch(/visor = gold/);
    expect(issueOf((s) => (s.wardrobe[1].materials = { main: 'nope@1.0.0' })).length).toBe(2);
    expect(issueOf((s) => (s.equipment[0].mount = 'tail' as never))[0]).toMatch(/unknown socket/);
  });

  it('keeps the face specification and the blocks consistent, both ways', () => {
    expect(issueOf((s) => (s.head.face = 'visible')).some((m) => m.startsWith('face:'))).toBe(true);
    const s = example();
    s.wardrobe[2].params = { visor: 'clear' };
    expect(resolve(s).issues.find((i) => i.area === 'face')?.severity).toBe('warning');
  });

  it('sockets follow the proportions', () => {
    const a = resolve(example());
    const p = a.body.proportions;
    expect(a.sockets['head-top'][1]).toBe(p.height);
    expect(a.sockets['shoulder-l'][0]).toBe(-a.sockets['shoulder-r'][0]);
    expect(a.sockets.chest[2]).toBeGreaterThan(0);
    expect(a.sockets.back[2]).toBeLessThan(0);
    expect(a.sockets['wrist-l'][1]).toBeLessThan(p.heights.hip);
  });
});

describe('hand-prop interaction model', () => {
  it('covers every prop the runtime can hold, and reuses the tablet grip contract for the board holds', () => {
    for (const h of HeldProp.options.filter((x) => x !== 'none')) expect(propForHeld(h as Exclude<HeldProp, 'none'>).legacy).toBe(h);
    for (const id of ['tablet@1.0.0', 'clipboard@1.0.0']) {
      const p = prop(id)!;
      for (const g of ['read', 'carry'] as const) {
        const hold = p.holds.find((x) => x.id === g)!;
        expect(hold.contract).toEqual({ kind: 'tablet-grip', grip: g, version: TABLET_GRIPS[g].version });
        const site = p.sites.find((s) => s.id === hold.sites.L)!;
        expect(site.grasp).toBe(TABLET_GRIPS[g].placement);
        expect(Object.keys(hold.sites)).toEqual([TABLET_GRIPS[g].hand]);
      }
    }
  });

  it('every hold of the library is feasible for small to large adult hands', () => {
    for (const p of PROPS)
      for (const h of p.holds)
        for (const hand of [0.165, 0.19, 0.215])
          expect(
            holdIssues(p, h.id, hand).filter((i) => i.severity === 'error'),
            `${p.id}/${h.id} @${hand}`,
          ).toEqual([]);
  });

  it('rejects spans a hand cannot close, wrong hands and loads too heavy for the grasp', () => {
    const base = prop('flashlight@1.0.0')!;
    const fat: PropDefinition = { ...base, sites: [{ ...base.sites[0], aperture: 0.12 }] };
    expect(holdIssues(fat, 'aim', 0.19)[0].message).toMatch(/outside 0.1–0.4/);
    const tablet = prop('tablet@1.0.0')!;
    const wrong: PropDefinition = { ...tablet, holds: [{ ...tablet.holds.find((h) => h.id === 'present')!, sites: { L: 'right-edge', R: 'left-edge' } }] };
    expect(holdIssues(wrong, 'present', 0.19).filter((i) => /is for the/.test(i.message)).length).toBe(2);
    const heavy: PropDefinition = { ...prop('portable-analyser@0.1.0')!, mass: 10 };
    expect(holdIssues(heavy, 'operate', 0.19).some((i) => i.severity === 'error')).toBe(true);
    const case25: PropDefinition = { ...prop('equipment-case@0.1.0')!, mass: 25 };
    expect(holdIssues(case25, 'carry', 0.19).map((i) => i.severity)).toEqual(['warning']);
    expect(holdIssues(tablet, 'juggle', 0.19)[0].message).toMatch(/no hold "juggle"/);
  });

  it('measures contact against any shape; on a box it agrees with the tablet measurement', () => {
    const box = { kind: 'box' as const, size: [0.25, 0.18, 0.012] as [number, number, number] };
    const pts = {
      index: [
        [0, 0, -0.008],
        [0.01, 0, -0.01],
      ] as Array<[number, number, number]>,
      thumb: [[0, 0, 0.003]] as Array<[number, number, number]>,
    };
    const c = shapeContacts(pts, box);
    const ref = digitContact(pts.index, [0.125, 0.09, 0.006])!;
    expect(c.index!.gap).toBeCloseTo(ref.gap, 9);
    expect(c.index!.face).toBe(ref.face);
    expect(c.thumb!.pen).toBeCloseTo(0.003, 9);
    const cyl = { kind: 'cylinder' as const, radius: 0.02, length: 0.2, axis: 'y' as const };
    expect(shapeSdf([0.03, 0, 0], cyl)).toBeCloseTo(0.01, 9);
    expect(shapeSdf([0, 0.15, 0], cyl)).toBeCloseTo(0.05, 9);
    expect(shapeSdf([0, 0, 0], cyl)).toBeCloseTo(-0.02, 9);
    expect(shapeSdf([0, 0, 0.05], { kind: 'sphere', radius: 0.04 })).toBeCloseTo(0.01, 9);
    const site = prop('flashlight@1.0.0')!.sites[0];
    const v = siteVerdict(site, shapeContacts({ palm: [[0.021, 0, 0]], index: [[0.03, 0, 0]], thumb: [[0.0, 0, 0]] }, cyl));
    expect(v).toContain('index: floats 10.0 mm off the surface');
    expect(v).toContain('thumb: penetrates 20.0 mm');
    expect(v).toContain('middle: not measured');
  });
});

describe('character gate', () => {
  it('never accepts on structure alone; internal Stage 1 (global stage 1) dependencies show as blocked while J is open', () => {
    const g = characterGate(resolve(example()), { holds: [{ prop: 'tablet@1.0.0', hold: 'read' }], stage1Accepted: false });
    expect(g.verdict).toBe('not-ready');
    const st = Object.fromEntries(g.results.map((r) => [r.criterion.id, r.status]));
    expect(st).toMatchObject({ C1: 'pass', C9: 'not-measured', C12: 'blocked', C13: 'blocked', C15: 'needs-review' });
    expect(Object.values(st)).not.toContain('fail');
    // criterion J (internal Stage 1) was accepted in the internal Stage 2 Part II brief (global stage 3): by default C12/C13
    // are open measurements, no longer blocked
    expect(STAGE1_J.accepted).toBe(true);
    const open = characterGate(resolve(example()));
    expect(open.results.find((r) => r.criterion.id === 'C12')!.status).toBe('not-measured');
    expect(open.verdict).toBe('not-ready');
  });

  it('fails the criteria a broken spec breaks', () => {
    const s = example();
    s.equipment.push({ component: 'gear-backpack@1.0.0' });
    const g = characterGate(resolve(s), { holds: [{ prop: 'tablet@1.0.0', hold: 'juggle' }] });
    const st = Object.fromEntries(g.results.map((r) => [r.criterion.id, r.status]));
    expect(st.C6).toBe('fail');
    expect(st.C9).toBe('fail');
  });

  it('C9 takes the grasp engine grips (Part V): an implausible grip fails, plausible ones stay not-measured with evidence', () => {
    const a = resolve(example());
    const ok = characterGate(a, { grips: { cases: [{ id: 'sample-vial@1.0.0 inspect', plausible: true }], evidence: ['drawn sample-vial-inspect: contacts 3 touching'] } });
    const c9 = ok.results.find((r) => r.criterion.id === 'C9')!;
    expect(c9.status).toBe('not-measured');
    expect(c9.evidence).toContain('1 grip(s) plausible for this hand');
    expect(c9.evidence).toContain('drawn sample-vial-inspect: contacts 3 touching');
    expect(c9.evidence.join(' ')).not.toMatch(/no holds requested/);
    const bad = characterGate(a, { grips: { cases: [{ id: 'supply-crate@1.0.0 lift', plausible: false, reason: 'out of reach' }], evidence: [] } });
    const b9 = bad.results.find((r) => r.criterion.id === 'C9')!;
    expect(b9.status).toBe('fail');
    expect(b9.evidence[0]).toMatch(/supply-crate@1.0.0 lift not plausible for this hand: out of reach/);
    // nothing requested: unchanged wording
    expect(characterGate(a).results.find((r) => r.criterion.id === 'C9')!.evidence).toEqual(['no holds requested']);
  });
});

describe('asset policy', () => {
  it('accepts the committed character asset manifest as it is', () => {
    const m = JSON.parse(fs.readFileSync('src/engines/cycles/assets.manifest.json', 'utf8'));
    for (const a of m.assets) expect(assetPolicyIssues(a), a.id).toEqual([]);
  });

  it('refuses non-commercial, unknown or unpinned assets', () => {
    const ok = {
      id: 'x',
      name: 'X',
      version: '1',
      kind: 'mesh',
      source: 'https://example.org',
      licence: 'CC0-1.0',
      licenceEvidence: 'LICENSE',
      commercialUse: 'yes',
      files: [{ path: 'assets/cache/x.obj', sha256: 'a'.repeat(64) }],
    };
    expect(assetPolicyIssues(ok)).toEqual([]);
    expect(assetPolicyIssues({ ...ok, licence: 'CC-BY-NC-4.0' })[0]).toMatch(/not allowed/);
    expect(assetPolicyIssues({ ...ok, licence: 'GPL-3.0-only' })[0]).toMatch(/owner's approval/);
    expect(assetPolicyIssues({ ...ok, commercialUse: 'unknown' })[0]).toMatch(/not confirmed/);
    expect(assetPolicyIssues({ ...ok, files: [{ path: 'docs/x.obj', sha256: 'zz' }] }).length).toBe(2);
  });
});

describe('published building blocks are immutable', () => {
  const snap = JSON.parse(fs.readFileSync('src/engines/character/system/snapshots.json', 'utf8')) as Record<string, string>;
  const h = (v: unknown) => crypto.createHash('sha256').update(stableJson(v)).digest('hex').slice(0, 16);
  it('every component and prop matches its published snapshot (publish a new version to change one)', () => {
    const now: Record<string, string> = {};
    for (const c of COMPONENTS) now[`component:${c.id}@${c.version}`] = h(c);
    for (const p of PROPS) now[`prop:${p.id}@${p.version}`] = h(p);
    expect(now).toEqual(snap);
  });
});
