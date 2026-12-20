// Character detail engine (Stage III Part V, §9; global stage 4): identity parameters with validated ranges,
// unsupported requests listed (never dropped), a stable fingerprint, and consistency of the identity across LOD levels,
// equipment states and shots, including the colour difference of the colours each representation declares. Rendered
// colour is not measured here (NOT TESTED by design).
import { describe, expect, it } from 'vitest';
import { EYES, SKINS } from '../src/engines/character/system/appearance.js';
import {
  checkIdentityConsistency,
  deltaE76,
  IDENTITY_TOLERANCE,
  identityFingerprint,
  IdentityParamsSchema,
  linearRgbToLab,
  MAX_REPRESENTATION_DELTA_E,
  parseIdentity,
  requireIdentity,
  SKIN_TONES,
  UNSUPPORTED_IDENTITY_FEATURES,
  type IdentityParams,
  type IdentityUse,
} from '../src/engines/character-detail/identity.js';

const BASE: IdentityParams = requireIdentity({ eyeColour: 'blue', hairColour: [0.08, 0.05, 0.03], hairStyle: 'short', skinToneIndex: 0 });

describe('identity parameters', () => {
  it('defaults fill the optional fields; the skin tones are the catalog skins in order', () => {
    expect(BASE).toEqual({ eyeColour: 'blue', irisScale: 1, hairColour: [0.08, 0.05, 0.03], hairStyle: 'short', browDensity: 1, lashLength: 0.009, skinToneIndex: 0 });
    expect(SKIN_TONES).toEqual(Object.keys(SKINS));
    expect(IdentityParamsSchema.shape.eyeColour.options).toEqual([...EYES]);
  });

  it('refuses every value outside its range (never clamps)', () => {
    const bad: Array<[string, unknown]> = [
      ['irisScale', 0.9],
      ['irisScale', 1.1],
      ['browDensity', 0.2],
      ['browDensity', 1.6],
      ['lashLength', 0.005],
      ['lashLength', 0.013],
      ['hairColour', [1.2, 0, 0]],
      ['hairColour', [0.1, 0.1]],
      ['skinToneIndex', -1],
      ['skinToneIndex', SKIN_TONES.length],
      ['skinToneIndex', 1.5],
      ['eyeColour', 'violet'],
      ['hairStyle', 'mohawk'],
    ];
    for (const [k, v] of bad) {
      const r = parseIdentity({ ...BASE, [k]: v });
      expect(r.ok, `${k}=${JSON.stringify(v)}`).toBe(false);
      expect(r.errors.join(' '), k).toContain(k);
    }
    for (const [k, v] of [
      ['irisScale', 0.91],
      ['irisScale', 1.09],
      ['browDensity', 0.25],
      ['lashLength', 0.012],
      ['skinToneIndex', SKIN_TONES.length - 1],
    ] as const)
      expect(parseIdentity({ ...BASE, [k]: v }).ok, `${k}=${v}`).toBe(true);
    expect(parseIdentity({ ...BASE, unknownKnob: 1 }).ok).toBe(false);
    expect(parseIdentity(null)).toMatchObject({ ok: false, errors: ['identity: not an object'] });
    expect(parseIdentity([1])).toMatchObject({ ok: false });
  });

  it('lists unsupported requests instead of dropping them', () => {
    const r = parseIdentity({ ...BASE, beard: 'full', Tattoos: ['arm'], 'facial-hair': true, makeup: 'none' });
    expect(r.ok).toBe(false);
    expect(r.errors).toEqual([]); // the rest is valid
    expect(r.unsupported).toEqual([
      { key: 'beard', feature: 'facial hair' },
      { key: 'Tattoos', feature: 'tattoos' },
      { key: 'facial-hair', feature: 'facial hair' },
      { key: 'makeup', feature: 'makeup' },
    ]);
    expect(() => requireIdentity({ ...BASE, scar: 'cheek', irisScale: 2 })).toThrow(/irisScale[\s\S]*scar: unsupported \(scars\)/);
    expect(new Set(Object.values(UNSUPPORTED_IDENTITY_FEATURES))).toEqual(new Set(['facial hair', 'expressions and visemes', 'tattoos', 'scars', 'prosthetics', 'makeup']));
  });

  it('the fingerprint is stable under key order and float noise away from a 1e-6 rounding boundary, and changes with every parameter', () => {
    const fp = identityFingerprint(BASE);
    expect(fp).toMatch(/^[0-9a-f]{16}$/);
    const reordered = Object.fromEntries(Object.entries(BASE).reverse()) as IdentityParams;
    expect(identityFingerprint(reordered)).toBe(fp);
    expect(identityFingerprint({ ...BASE, irisScale: 1 + 1e-9 })).toBe(fp);
    const variants: IdentityParams[] = [
      { ...BASE, eyeColour: 'green' },
      { ...BASE, irisScale: 1.01 },
      { ...BASE, hairColour: [0.08, 0.05, 0.031] },
      { ...BASE, hairStyle: 'bob' },
      { ...BASE, browDensity: 0.9 },
      { ...BASE, lashLength: 0.01 },
      { ...BASE, skinToneIndex: 1 },
    ];
    const prints = variants.map(identityFingerprint);
    for (const p of prints) expect(p).not.toBe(fp);
    expect(new Set(prints).size).toBe(variants.length);
  });
});

describe('colour', () => {
  it('Lab of reference colours (D65): white L* 100, black 0, mid grey 0.18 → L* ≈ 49.5', () => {
    const w = linearRgbToLab([1, 1, 1]);
    expect(w[0]).toBeCloseTo(100, 3);
    expect(Math.abs(w[1])).toBeLessThan(0.01);
    expect(Math.abs(w[2])).toBeLessThan(0.01);
    expect(linearRgbToLab([0, 0, 0])[0]).toBeCloseTo(0, 6);
    expect(linearRgbToLab([0.18, 0.18, 0.18])[0]).toBeCloseTo(49.5, 1);
    expect(deltaE76([0.2, 0.1, 0.05], [0.2, 0.1, 0.05])).toBe(0);
    expect(deltaE76([1, 1, 1], [0, 0, 0])).toBeCloseTo(100, 3);
  });
});

describe('identity consistency across LOD, equipment and shots', () => {
  const hair = BASE.hairColour;
  const uses = (over: Partial<IdentityUse>[] = []): IdentityUse[] => [
    { shot: 'S01', lod: 'L0', equipment: 'none', params: BASE, representations: [{ component: 'hair', level: 'L0', colour: hair }] },
    { shot: 'S01', lod: 'L2', equipment: 'none', params: BASE, representations: [{ component: 'hair', level: 'L2', colour: [0.081, 0.05, 0.03] }] },
    { shot: 'S02', lod: 'L1', equipment: 'helmet-clear', params: BASE, representations: [{ component: 'eyebrows', level: 'L1', colour: [0.079, 0.05, 0.03] }] },
    ...over.map((o, i) => ({ shot: `S0${i + 3}`, params: BASE, ...o })),
  ];

  it('one identity everywhere: PASS, with the declared colours within the just-noticeable difference', () => {
    const { checks, differences } = checkIdentityConsistency(uses());
    expect(differences).toEqual([]);
    const byId = Object.fromEntries(checks.map((c) => [c.id, c]));
    expect(byId['identity.params']).toMatchObject({ status: 'PASS', value: 0 });
    expect(byId['identity.params'].detail).toContain(identityFingerprint(BASE));
    expect(byId['identity.colour.hair'].status).toBe('PASS');
    expect(byId['identity.colour.hair'].value!).toBeLessThanOrEqual(MAX_REPRESENTATION_DELTA_E);
    expect(byId['identity.colour.eyes'].status).toBe('NOT TESTED'); // no eye representation declared a colour
    expect(byId['identity.colour.rendered'].status).toBe('NOT TESTED');
  });

  it('values within the tolerance are one identity even across a rounding boundary (the fingerprint may differ: a cache miss)', () => {
    const a = 0.9000005;
    const b = a - 2e-16;
    expect(Math.round(a * 1e6)).not.toBe(Math.round(b * 1e6)); // the boundary case of the review
    const { checks, differences } = checkIdentityConsistency(
      uses([{ params: { ...BASE, browDensity: a } }, { shot: 'S09', params: { ...BASE, browDensity: b } }]).filter((u) => u.params.browDensity !== 1),
    );
    expect(differences).toEqual([]);
    const c = checks.find((x) => x.id === 'identity.params')!;
    expect(c.status).toBe('PASS');
    expect(c.detail).toMatch(/2 fingerprints/);
    // a real difference just above the tolerance is still a FAIL
    const far = checkIdentityConsistency([
      { shot: 'A', params: { ...BASE, browDensity: 0.9 } },
      { shot: 'B', params: { ...BASE, browDensity: 0.9 + 3 * IDENTITY_TOLERANCE } },
    ]);
    expect(far.differences.map((d) => d.field)).toEqual(['browDensity']);
  });

  it('a declared colour that is not linear RGB in 0..1 (NaN, negative, above 1, wrong length) is refused, never a PASS', () => {
    for (const colour of [
      [Number.NaN, 0.05, 0.03],
      [Number.NaN, Number.NaN, Number.NaN],
      [-3, 0.05, 0.03],
      [40, 40, 40],
      [0.1, 0.2],
    ] as unknown as Array<[number, number, number]>)
      expect(() => checkIdentityConsistency(uses([{ representations: [{ component: 'hair', level: 'L2', colour }] }])), JSON.stringify(colour)).toThrow(/colour .* refused/);
  });

  it('a parameter that differs between uses is a FAIL naming the field, the values and where each is used', () => {
    const { checks, differences } = checkIdentityConsistency(
      uses([
        { lod: 'L3', equipment: 'hood', params: { ...BASE, lashLength: 0.006 } },
        { shot: 'S04', params: { ...BASE, eyeColour: 'green' } },
      ]),
    );
    expect(differences.map((d) => d.field)).toEqual(['eyeColour', 'lashLength']);
    const lash = differences.find((d) => d.field === 'lashLength')!;
    expect(lash.values).toEqual([
      { value: 0.009, uses: ['S01/L0/none', 'S01/L2/none', 'S02/L1/helmet-clear', 'S04'] },
      { value: 0.006, uses: ['S03/L3/hood'] },
    ]);
    const c = checks.find((x) => x.id === 'identity.params')!;
    expect(c).toMatchObject({ status: 'FAIL', value: 2 });
    expect(c.detail).toMatch(/lashLength \(0\.009 in .* vs 0\.006 in S03\/L3\/hood\)/);
  });

  it('a representation whose declared colour drifts beyond ΔE 2.3 is a FAIL naming the pair', () => {
    const { checks } = checkIdentityConsistency(uses([{ lod: 'L3', representations: [{ component: 'hair', level: 'L3', colour: [0.12, 0.05, 0.03] }] }]));
    const c = checks.find((x) => x.id === 'identity.colour.hair')!;
    expect(c.status).toBe('FAIL');
    expect(c.value!).toBeGreaterThan(MAX_REPRESENTATION_DELTA_E);
    expect(c.detail).toMatch(/S03\/L3:hair@L3/);
    expect(c.detail).toMatch(/rendered colour not measured/);
  });

  it('eye representations are compared with each other', () => {
    const eyeUses: IdentityUse[] = [
      { shot: 'S01', lod: 'L0', params: BASE, representations: [{ component: 'eyes', level: 'L0', colour: [0.1, 0.2, 0.4] }] },
      { shot: 'S01', lod: 'L3', params: BASE, representations: [{ component: 'eyes', level: 'L3', colour: [0.1, 0.2, 0.41] }] },
    ];
    const ok = checkIdentityConsistency(eyeUses).checks.find((x) => x.id === 'identity.colour.eyes')!;
    expect(ok.status).toBe('PASS');
    const drift = checkIdentityConsistency([...eyeUses, { shot: 'S02', params: BASE, representations: [{ component: 'eyes', level: 'L2', colour: [0.2, 0.2, 0.2] }] }]).checks.find(
      (x) => x.id === 'identity.colour.eyes',
    )!;
    expect(drift.status).toBe('FAIL');
  });

  it('no uses: NOT TESTED, not PASS', () => {
    expect(checkIdentityConsistency([]).checks).toEqual([{ id: 'identity.params', status: 'NOT TESTED', detail: 'no uses given' }]);
  });
});
