import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseHeadExport, readHeadExport } from '../src/engines/character-detail/head-export.js';
import {
  EYE_CONTRACT,
  HAIR_STRAND_CONTRACT,
  JAW_CONTRACT,
  RIG_CONTRACTS,
  checkDeformationScopes,
  checkRigContract,
  compareExportAxes,
  detectAxis,
  formatAxis,
  parseAxis,
  rigAxes,
  rigChecks,
  rigidCarry,
  type RigLike,
} from '../src/engines/character-detail/rig-contracts.js';
import { loadRigFixture } from './motion-fixture.js';

// The CC0 MakeHuman rig of tests/fixtures/motion and the face fixture (e2e-01 reduced, README-face.md).
const FACE = 'tests/fixtures/character-detail/head-e2e-01.json';

/** The MakeHuman rig with parents as names, so bones can be removed or renamed without re-indexing. */
function namedRig(): { bones: string[]; parents: Array<string | null>; rest: number[] } {
  const r = loadRigFixture();
  return { bones: [...r.bones], parents: r.parents.map((p) => (p >= 0 ? r.bones[p] : null)), rest: r.rest };
}

const without = (rig: ReturnType<typeof namedRig>, bone: string): RigLike => {
  const keep = rig.bones.map((b) => b !== bone);
  return { bones: rig.bones.filter((_, i) => keep[i]), parents: rig.parents.filter((_, i) => keep[i]) };
};

/** head under neck03 and `chains` strand chains of `length` bones rooted on the head. */
function strandRig(chains: number, length: number): RigLike {
  const bones = ['neck03', 'head'],
    parents: Array<string | null> = [null, 'neck03'];
  for (let c = 0; c < chains; c++)
    for (let s = 0; s < length; s++) {
      bones.push(`hair.${c}.${s}`);
      parents.push(s === 0 ? 'head' : `hair.${c}.${s - 1}`);
    }
  return { bones, parents };
}

describe('rig compatibility contracts', () => {
  it('accepts the MakeHuman rig for every Part V contract; the strand-bone hair rig is absent', () => {
    const rig = loadRigFixture();
    for (const c of RIG_CONTRACTS.filter((c) => c.id !== 'hair-strands')) expect(checkRigContract(c, rig), c.id).toMatchObject({ status: 'PASS', missing: [], wrongParents: [] });
    const h = checkRigContract(HAIR_STRAND_CONTRACT, rig);
    expect(h.status).toBe('FAIL');
    expect(h.missing).toEqual(['^hair\\.(\\d+)\\.(\\d+)$ ×8']);
    expect(h.problems[0]).toMatch(/0 bone chain\(s\) match/);
  });

  it('fails a rig without a jaw, with renamed eye bones or with a jaw on the wrong parent', () => {
    const rig = namedRig();
    const noJaw = checkRigContract(JAW_CONTRACT, without(rig, 'jaw'));
    expect(noJaw.status).toBe('FAIL');
    expect(noJaw.missing).toEqual(['jaw']);
    expect(noJaw.problems[0]).toMatch(/required bone "jaw" is missing/);

    const renamed = { ...rig, bones: rig.bones.map((b) => (b === 'eye.L' ? 'Eye_L' : b)) };
    const eyes = checkRigContract(EYE_CONTRACT, renamed);
    expect(eyes.status).toBe('FAIL');
    expect(eyes.missing).toEqual(['eye.L']);

    const moved = { ...rig, parents: rig.parents.map((p, i) => (rig.bones[i] === 'jaw' ? 'neck03' : p)) };
    const jaw = checkRigContract(JAW_CONTRACT, moved);
    expect(jaw.status).toBe('FAIL');
    expect(jaw.wrongParents).toEqual([{ bone: 'jaw', expected: 'head', actual: 'neck03' }]);
  });

  it('fails an eye bone that is not under the head', () => {
    const rig = namedRig();
    const off = { ...rig, parents: rig.parents.map((p, i) => (rig.bones[i] === 'special06.L' ? 'neck03' : p)) };
    const r = checkRigContract(EYE_CONTRACT, off);
    expect(r.status).toBe('FAIL');
    expect(r.wrongParents).toEqual([{ bone: 'special06.L', expected: 'head', actual: 'neck03' }]);
    expect(r.problems.some((p) => /bone "eye.L" is not under "head"/.test(p))).toBe(true);
  });

  it('checks strand-bone hair chains: count, length, single root on the head, no branches', () => {
    expect(checkRigContract(HAIR_STRAND_CONTRACT, strandRig(8, 3)).status).toBe('PASS');
    const few = checkRigContract(HAIR_STRAND_CONTRACT, strandRig(7, 3));
    expect(few.status).toBe('FAIL');
    expect(few.problems[0]).toMatch(/7 bone chain\(s\) match/);
    expect(checkRigContract(HAIR_STRAND_CONTRACT, strandRig(8, 2)).problems).toContain('hair-strands: chain 0 has 2 bones, the contract needs at least 3');

    const rooted = strandRig(8, 3) as { bones: string[]; parents: Array<string | null> };
    rooted.parents[rooted.bones.indexOf('hair.3.0')] = 'neck03';
    expect(checkRigContract(HAIR_STRAND_CONTRACT, rooted).problems).toContain('hair-strands: chain 3 root "hair.3.0" has parent "neck03", the contract needs "head"');

    const branched = strandRig(8, 3) as { bones: string[]; parents: Array<string | null> };
    branched.parents[branched.bones.indexOf('hair.5.2')] = 'hair.5.0';
    expect(checkRigContract(HAIR_STRAND_CONTRACT, branched).problems).toContain('hair-strands: chain 5 branches (a strand chain is linear)');
  });
});

describe('rig axes', () => {
  it('reads and writes the exporter axis notation', () => {
    expect(parseAxis('Z-1')).toEqual({ axis: 'Z', sign: -1 });
    expect(parseAxis('X1')).toEqual({ axis: 'X', sign: 1 });
    expect(parseAxis(null)).toBeNull();
    expect(formatAxis(parseAxis('Z-1'))).toBe('Z-1');
    expect(() => parseAxis('Q2')).toThrow(/cannot read "Q2"/);
  });

  it('detects the axis from rest matrices: X turns +Y towards +Z, Z turns it towards −X', () => {
    const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    expect(detectAxis([I], [0, 0, 1])).toMatchObject({ axis: 'X', sign: 1, tie: false });
    expect(detectAxis([I], [-1, 0, 0])).toMatchObject({ axis: 'Z', sign: 1, tie: false });
    expect(detectAxis([I], [0, 0, -1])).toMatchObject({ axis: 'X', sign: -1 });
    // a want along the bone (+Y) moves no tail: every candidate scores 0
    expect(detectAxis([I], [0, 1, 0]).tie).toBe(true);
  });

  it('gives the MakeHuman jaw and eye axes', () => {
    const ax = rigAxes(loadRigFixture());
    expect([formatAxis(ax.jaw), formatAxis(ax.eyeYaw), formatAxis(ax.eyePitch)]).toEqual(['Z-1', 'X1', 'Z-1']);
    expect([ax.jaw!.tie, ax.eyeYaw!.tie, ax.eyePitch!.tie]).toEqual([false, false, false]);
    expect(ax.eyePitch!.score).toBeGreaterThan(0.99);
    expect(rigAxes({ bones: ['head'], parents: [null] })).toEqual({ jaw: null, eyeYaw: null, eyePitch: null });
  });

  it('compares the axes an export used with its rest matrices, and flags search ties', () => {
    const doc = JSON.parse(readFileSync(FACE, 'utf8'));
    expect(compareExportAxes(parseHeadExport(doc))).toMatchObject({ status: 'PASS', problems: [], ties: [] });

    const wrong = structuredClone(doc);
    wrong.axes.eyePitch = 'X1';
    const w = compareExportAxes(parseHeadExport(wrong));
    expect(w.status).toBe('FAIL');
    expect(w.problems).toEqual(['eyePitch: the export used X1, the rest matrices give Z-1']);

    const tied = structuredClone(doc);
    tied.axisSearch.eyePitch = [
      { axis: 'Z', sign: -1, score: 0.5 },
      { axis: 'X', sign: 1, score: 0.5 },
    ];
    const t = compareExportAxes(parseHeadExport(tied));
    expect(t.status).toBe('FAIL');
    expect(t.ties).toHaveLength(1);

    const bare = structuredClone(doc);
    delete bare.bones.rest;
    expect(compareExportAxes(parseHeadExport(bare)).status).toBe('NOT TESTED');
    expect(compareExportAxes(parseHeadExport(bare), loadRigFixture()).status).toBe('PASS');

    // an export that names no axis compares nothing: NOT TESTED, not PASS (before review it passed)
    const none = structuredClone(doc);
    none.axes = { jaw: null, eyeYaw: null, eyePitch: null };
    delete none.axisSearch;
    expect(compareExportAxes(parseHeadExport(none))).toMatchObject({ status: 'NOT TESTED', problems: [] });
  });
});

describe('deformation scopes', () => {
  it('carries points rigidly from one bone matrix to another', () => {
    const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const B = [0, -1, 0, 0.5, 1, 0, 0, 0, 0, 0, 1, 2, 0, 0, 0, 1];
    expect(rigidCarry(I, I, [1, 2, 3])).toEqual([1, 2, 3]);
    const q = rigidCarry(I, B, [1, 0, 0]);
    expect(q[0]).toBeCloseTo(0.5, 12);
    expect(q[1]).toBeCloseTo(1, 12);
    expect(q[2]).toBeCloseTo(2, 12);
    const back = rigidCarry(B, B, [0.3, -0.2, 0.7]);
    back.forEach((v, k) => expect(v).toBeCloseTo([0.3, -0.2, 0.7][k], 12));
  });

  it('accepts the face fixture: jaw moves only jaw-weighted skin; eyes within 0.5 mm of rigid', () => {
    const checks = checkDeformationScopes(readHeadExport(FACE));
    const by = Object.fromEntries(checks.map((c) => [c.id, c]));
    expect(by['rig.scope.jaw30']).toMatchObject({ status: 'PASS', value: 0 });
    // the eye proxies deviate 0.09 mm from their eye bones at 15° pitch, in the full export as well
    expect(by['rig.scope.lookUp']).toMatchObject({ status: 'PARTIAL', value: 0 });
    expect(by['rig.scope.lookUp'].detail).toMatch(/eyes.L vs eye bone 0.09 mm \(PARTIAL\)/);
  });

  it('fails a state that moves skin no driven bone weights', () => {
    const doc = JSON.parse(readFileSync(FACE, 'utf8'));
    const ex0 = parseHeadExport(doc);
    const jaw = ex0.doc.static.skin.drivers!.jawChain;
    const eyes = ex0.doc.static.skin.drivers!.eyes;
    const v = jaw.findIndex((w, i) => w === 0 && eyes[i] === 0);
    expect(v).toBeGreaterThanOrEqual(0);
    const st = doc.states.find((s: { name: string }) => s.name === 'jaw30');
    st.geometry.skin[3 * v + 2] += 0.001;
    const c = checkDeformationScopes(parseHeadExport(doc)).find((x) => x.id === 'rig.scope.jaw30')!;
    expect(c.status).toBe('FAIL');
    expect(c.value).toBe(1);
  });

  it('lists contracts, axes, ranges and scopes in one report', () => {
    const doc = JSON.parse(readFileSync(FACE, 'utf8'));
    const ids = rigChecks(parseHeadExport(doc)).map((c) => `${c.id}:${c.status}`);
    expect(ids).toEqual([
      'rig.contract.facial:PASS',
      'rig.contract.jaw:PASS',
      'rig.contract.eyes:PASS',
      'rig.contract.scalp:PASS',
      'rig.contract.hair:PASS',
      'rig.contract.hair-strands:NOT TESTED',
      'rig.axes:PASS',
      'rig.scope.jaw30:PASS',
      'rig.scope.lookUp:PARTIAL',
    ]);
    doc.states.find((s: { name: string }) => s.name === 'jaw30').jaw = 35;
    expect(rigChecks(parseHeadExport(doc)).find((c) => c.id === 'rig.range.jaw30')).toMatchObject({ status: 'FAIL', detail: 'jaw 35° outside 0–30 (provisional ranges)' });
  });
});
