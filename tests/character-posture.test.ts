import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  approvalStatus,
  changedLayers,
  fingerprints,
  habitualPosture,
  parseCharacterSpec,
  proportions,
  resolve,
  variantIssues,
  type ApprovalRecord,
  type CharacterSpec,
} from '../src/engines/character/system/index.js';
import { HABITUAL_POSTURES, habitualEyeHeight, overheadReach, postureChecks, seatRange, STANDARD_SEAT } from '../src/engines/character/system/posture.js';
import { bodyRequest } from '../src/engines/character/system/generation.js';

const example = (): CharacterSpec => parseCharacterSpec(JSON.parse(fs.readFileSync('config/characters/example-senior-biotechnologist.json', 'utf8')));
const bench = (n: string): CharacterSpec => parseCharacterSpec(JSON.parse(fs.readFileSync(`config/characters/benchmark/${n}.json`, 'utf8')));
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const body = (height: number, skeletalForm: number) => proportions({ height, build: 0.5, muscularity: 0.5, frame: 0.5, skeletalForm }, '1.1.0');

describe('posture is separate from anatomy', () => {
  it('changing the habitual posture changes only the posture layer: not body, identity or appearance', () => {
    const a = example();
    expect(habitualPosture(a)).toBe('upright');
    const b = clone(a);
    b.body.posture = 'stooped';
    expect(changedLayers(a, b)).toEqual(['posture']);
    expect(fingerprints(b).identity).toBe(fingerprints(a).identity);
    expect(fingerprints(b).appearance).toBe(fingerprints(a).appearance);
    expect(fingerprints(b).layers.body).toBe(fingerprints(a).layers.body);
  });

  it('the top-level posture and the legacy body.posture are the same layer; moving it changes nothing', () => {
    const a = example();
    const { posture, ...anatomy } = a.body;
    const b = parseCharacterSpec({ ...clone(a), body: anatomy, posture: { habitual: posture } });
    expect(changedLayers(a, b)).toEqual([]);
    expect(fingerprints(b).identity).toBe(fingerprints(a).identity);
  });

  it('two places that disagree are a spec error, not a silent choice', () => {
    const a = clone(example()) as unknown as Record<string, unknown>;
    expect(() => parseCharacterSpec({ ...a, posture: { habitual: 'relaxed' } })).toThrow(/disagree/);
  });

  it('posture never reaches the body generator, the proportions or an approval', () => {
    const a = bench('bench-06-tall-lean-asymmetric');
    const b = clone(a);
    b.body.posture = 'upright';
    expect(bodyRequest(b, { skeletalForm: 1 }).requestHash).toBe(bodyRequest(a, { skeletalForm: 1 }).requestHash);
    expect(resolve(b).body.proportions).toEqual(resolve(a).body.proportions);
    const f = fingerprints(a);
    const record: ApprovalRecord = {
      identity: a.identity.id,
      version: a.identity.version,
      appearance: f.appearance,
      layers: f.layers,
      generator: a.generation.generator,
      evidence: 'x',
      approvedBy: 'x',
      date: '2026-12-07',
    };
    expect(approvalStatus(record, b)).toEqual({ state: 'current' });
  });

  it('a variant may change posture, not the body', () => {
    const base = example();
    const v = clone(base);
    v.identity.variantOf = `${base.identity.id}@${base.identity.version}`;
    v.body.posture = 'relaxed';
    expect(variantIssues(base, v)).toEqual([]);
  });
});

describe('static posture validation', () => {
  it('every habitual posture lowers the eye no more than its offsets allow; neutral is the anatomy', () => {
    const p = body(1.75, 0.5);
    expect(habitualEyeHeight(p, 'neutral')).toBeCloseTo(p.heights.eye, 3);
    const eyes = HABITUAL_POSTURES.map((h) => habitualEyeHeight(p, h));
    expect(eyes[3]).toBeLessThan(eyes[2]!);
    expect(p.heights.eye - eyes[3]!).toBeLessThan(0.08);
  });

  it('the shortest and tallest supported bodies sit on a standard chair; the seat range follows the legs', () => {
    for (const [h, t] of [
      [1.4, 0],
      [2.1, 1],
    ] as const) {
      const checks = postureChecks(body(h, t));
      expect(checks.find((c) => c.posture === 'sitting')!.severity).toBe('info');
      const r = seatRange(body(h, t))!;
      expect(r.min).toBeLessThanOrEqual(STANDARD_SEAT);
      expect(r.max).toBeGreaterThanOrEqual(STANDARD_SEAT);
    }
    expect(seatRange(body(2.1, 1))!.max).toBeGreaterThan(seatRange(body(1.4, 0))!.max);
  });

  it('an impossible combination fails clearly and does not alter the body', () => {
    const p = body(1.4, 0);
    const before = JSON.stringify(p);
    const high = postureChecks(p, { seatHeight: 0.8 }).find((c) => c.posture === 'sitting')!;
    expect(high.severity).toBe('error');
    expect(high.message).toMatch(/unsupported: seat 0.80 m is too high: the feet would hang/);
    const tall = body(2.1, 1);
    const low = postureChecks(tall, { ceiling: 2.2 }).find((c) => c.posture === 'arms-raised')!;
    expect(low.severity).toBe('error');
    expect(low.value).toBe(overheadReach(tall));
    expect(JSON.stringify(p)).toBe(before);
  });
});
