/**
 * H1 regression (Stage III Part IV, global stage 4): the default correctives must be continuous in the pose.
 *
 * A corrective that is continuous changes its correction by less and less as the pose step gets smaller; one with a
 * switch keeps a jump of the same size however finely the motion is sampled. Each test sweeps a smooth one-parameter
 * deformation at two resolutions (N and 2N steps) and compares the largest change of any vertex's correction between
 * neighbouring steps. The 1.0.0 correctives are run on the same sweeps to show that the fixture detects the jumps they
 * were retired for (docs/deformation/TEMPORAL.md §3 and §8).
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  CONTACT_ID,
  CONTACT21_VERSION,
  DEFAULT_CONTACT,
  DEFAULT_CONTACT2,
  DEFAULT_CORRECTIVES,
  DEFAULT_TENSION_RELAX,
  DEFAULT_TENSION_RELAX2,
  JOINT_VOLUME_ID,
  JOINT_VOLUME11_VERSION,
  TENSION_RELAX_ID,
  TENSION_RELAX2_VERSION,
  deformPose,
  deformationConfig,
  prepareBody,
  resolveContacts,
  resolveContacts2,
  tensionRelax,
  tensionRelax2,
  trackDeformer,
} from '../src/engines/deformation/index.js';
import { meshTopology } from '../src/engines/deformation/topology.js';
import { bendStackParts, forearmAt, neckForearmBody, withStackParts } from './deformation-head-fixture.js';

type Frame = { X: Float64Array; R: Float64Array };

/** Largest change of any vertex's correction between neighbouring steps, and that over the largest input motion. */
function sweep(N: number, frame: (t: number) => Frame, correct: (f: Frame) => Float64Array): { worstMm: number; ratio: number } {
  let prevC: Float64Array | null = null;
  let prevX: Float64Array | null = null;
  let worst = 0,
    ratio = 0;
  for (let i = 0; i <= N; i++) {
    const f = frame(i / N);
    const P = correct(f);
    const C = P.map((p, k) => p - f.X[k]);
    if (prevC && prevX) {
      let m = 0,
        motion = 0;
      for (let v = 0; v < C.length / 3; v++) {
        m = Math.max(m, Math.hypot(C[v * 3] - prevC[v * 3], C[v * 3 + 1] - prevC[v * 3 + 1], C[v * 3 + 2] - prevC[v * 3 + 2]));
        motion = Math.max(motion, Math.hypot(f.X[v * 3] - prevX[v * 3], f.X[v * 3 + 1] - prevX[v * 3 + 1], f.X[v * 3 + 2] - prevX[v * 3 + 2]));
      }
      if (m > worst) {
        worst = m;
        ratio = m / motion;
      }
    }
    prevC = C;
    prevX = f.X;
  }
  return { worstMm: worst * 1000, ratio };
}

/** A flat grid of n × n quads in the plane z = z0 (normals +Z when `up`). */
function sheet(n: number, z0: number, up: boolean, offset: number): { X: number[]; faces: number[][] } {
  const X: number[] = [];
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) X.push(i / n - 0.5, j / n - 0.5, z0);
  const faces: number[][] = [];
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const a = offset + j * (n + 1) + i;
      const q = [a, a + 1, a + n + 2, a + n + 1];
      faces.push(up ? q : [...q].reverse());
    }
  return { X, faces };
}

/** SHA-256 (24 hex) of the float64 bit patterns. */
const bits = (a: Float64Array): string =>
  createHash('sha256')
    .update(Buffer.from(a.buffer, a.byteOffset, a.byteLength))
    .digest('hex')
    .slice(0, 24);

const identityRotations = (nv: number): Float64Array => {
  const R = new Float64Array(nv * 9);
  for (let v = 0; v < nv; v++) R.set([1, 0, 0, 0, 1, 0, 0, 0, 1], v * 9);
  return R;
};

/** Two facing sheets 2 mm apart; the upper one's middle is pressed through the lower one by 1–8 mm as t goes 0 → 1. */
function pressFixture() {
  const a = sheet(8, 0, true, 0);
  const b = sheet(8, 0, false, a.X.length / 3);
  const nv = (a.X.length + b.X.length) / 3;
  const topo = meshTopology(nv, [...a.faces, ...b.faces]);
  const R = identityRotations(nv);
  const parts = Array.from({ length: nv }, (_, v) => (v < a.X.length / 3 ? 'torso' : 'arm.L')) as Array<'torso' | 'arm.L'>;
  const bind = [...a.X, ...b.X.map((x, i) => (i % 3 === 2 ? 0.05 : x))];
  const frame = (t: number): Frame => {
    const amp = 0.001 + 0.007 * t;
    return { X: Float64Array.from([...a.X, ...b.X.map((x, i) => (i % 3 === 2 ? 0.002 - amp * Math.max(0, 1 - Math.hypot(b.X[i - 2], b.X[i - 1]) / 0.2) : x))]), R };
  };
  return { topo, parts, bind, frame };
}

/**
 * A sheet folding about a hinge at y = −0.1 by up to 1.6 rad; across the hinge (y from −0.1 to 0.1) the skinning
 * rotation blends and the rows are stretched, as at a bending joint.
 */
function hingeFixture() {
  const s = sheet(10, 0, true, 0);
  const nv = s.X.length / 3;
  const topo = meshTopology(nv, s.faces);
  const labels = Array(nv).fill('pelvis.L');
  const frame = (t: number): Frame => {
    const X = Float64Array.from(s.X);
    const R = new Float64Array(nv * 9);
    for (let v = 0; v < nv; v++) {
      const w = Math.min(1, Math.max(0, (s.X[v * 3 + 1] + 0.1) / 0.2));
      const angle = 1.6 * t * w;
      const c = Math.cos(angle),
        si = Math.sin(angle);
      const yy = (s.X[v * 3 + 1] + 0.1) * (1 + 3 * w * (1 - w) * 1.6 * t);
      X[v * 3 + 1] = -0.1 + c * yy;
      X[v * 3 + 2] = si * yy;
      R.set([1, 0, 0, 0, c, -si, 0, si, c], v * 9);
    }
    return { X, R };
  };
  return { topo, labels, rest: s.X, frame };
}

describe('H1: the default correctives are continuous in the pose', () => {
  it('the default stack uses the continuous versions with their continuous options', () => {
    expect(DEFAULT_CORRECTIVES.map((c) => `${c.id}@${c.version}`)).toEqual([
      `${TENSION_RELAX_ID}@${TENSION_RELAX2_VERSION}`,
      `${TENSION_RELAX_ID}@${TENSION_RELAX2_VERSION}`,
      `${JOINT_VOLUME_ID}@${JOINT_VOLUME11_VERSION}`,
      `${CONTACT_ID}@${CONTACT21_VERSION}`,
    ]);
    expect(DEFAULT_CORRECTIVES[3].options).toEqual({});
    // the options that remove 1.0.0's switches (TEMPORAL.md §8): one guard evaluation, no benefit test, Gauss-Seidel
    // projection, normals of the current surface, a fold check after the projection; hand-internal pairs ignored
    expect(DEFAULT_CONTACT2.guardMode).toBe('single');
    expect(DEFAULT_CONTACT2.benefitRings).toBe(0);
    expect(DEFAULT_CONTACT2.projection).toBe('gauss-seidel');
    expect(DEFAULT_CONTACT2.normals).toBe('current');
    expect(DEFAULT_CONTACT2.postGuard).toBe(true);
    expect(DEFAULT_CONTACT2.ignoreWithin).toEqual(['hand.L', 'hand.R']);
  });

  it('skin-contact: 2.0.0 changes its correction less as the press is sampled more finely; 1.0.0 keeps a jump', () => {
    const { topo, parts, bind, frame } = pressFixture();
    const v2 = (f: Frame) => resolveContacts2(topo, bind, f.X, f.R, parts, new Set(), DEFAULT_CONTACT2).positions;
    const v1 = (f: Frame) => resolveContacts(topo, bind, f.X, f.R, parts, new Set(), DEFAULT_CONTACT).positions;
    const a32 = sweep(32, frame, v2),
      a64 = sweep(64, frame, v2);
    // measured: 0.204 → 0.131 mm, at most 1.2 × the largest input motion of the step
    expect(a64.worstMm).toBeLessThan(0.75 * a32.worstMm);
    expect(a64.ratio).toBeLessThan(2);
    const b32 = sweep(32, frame, v1),
      b64 = sweep(64, frame, v1);
    // measured: 1.21 → 1.55 mm, 14 × the input motion: a switch
    expect(b64.worstMm).toBeGreaterThan(0.9 * b32.worstMm);
    expect(b64.ratio).toBeGreaterThan(5);
  });

  it('tension-relax: 2.0.0 changes its correction less as a folding hinge is sampled more finely; 1.0.0 keeps a jump', () => {
    const { topo, labels, rest, frame } = hingeFixture();
    const v2 = (f: Frame) => tensionRelax2(topo, rest, f.X, f.R, labels, DEFAULT_TENSION_RELAX2).positions;
    const v1 = (f: Frame) => tensionRelax(topo, rest, f.X, f.R, labels, DEFAULT_TENSION_RELAX).positions;
    const a64 = sweep(64, frame, v2),
      a128 = sweep(128, frame, v2);
    // measured: 3.98 → 2.01 mm, 0.27 × the input motion (halves with the step)
    expect(a128.worstMm).toBeLessThan(0.6 * a64.worstMm);
    expect(a128.ratio).toBeLessThan(0.5);
    const b64 = sweep(64, frame, v1),
      b128 = sweep(128, frame, v1);
    // measured: 15.0 → 15.5 mm (the guard's rounds switch), 2 × the input motion
    expect(b128.worstMm).toBeGreaterThan(0.9 * b64.worstMm);
    expect(b128.worstMm).toBeGreaterThan(4 * a128.worstMm);
  });

  it('both 2.0.0 correctives are bit-for-bit repeatable', () => {
    const p = pressFixture();
    const f = p.frame(0.55);
    const c1 = resolveContacts2(p.topo, p.bind, f.X, f.R, p.parts, new Set(), DEFAULT_CONTACT2);
    const c2 = resolveContacts2(p.topo, p.bind, f.X, f.R, p.parts, new Set(), DEFAULT_CONTACT2);
    expect(Array.from(c2.positions)).toEqual(Array.from(c1.positions));
    expect(c1.maxDisplacement).toBeGreaterThan(0);
    const h = hingeFixture();
    const g = h.frame(0.8);
    const t1 = tensionRelax2(h.topo, h.rest, g.X, g.R, h.labels, DEFAULT_TENSION_RELAX2);
    const t2 = tensionRelax2(h.topo, h.rest, g.X, g.R, h.labels, DEFAULT_TENSION_RELAX2);
    expect(Array.from(t2.positions)).toEqual(Array.from(t1.positions));
    expect(t1.activeVertices).toBeGreaterThan(0);
  });

  it('2.0.0 outputs are bit-identical to the values recorded on the development machine (H3 cross-machine evidence)', () => {
    // SHA-256 of the float64 bit patterns, recorded on the development container (x86-64, Node 22). CI runs this on a
    // GitHub Actions runner: a pass there is evidence of bit-identical results on a second machine for these fixtures
    // (synthetic, not the real bodies). A failure would mean the results are machine-dependent: then compare with a
    // tolerance and record that in TEMPORAL.md §8 rather than updating the hash.
    const p = pressFixture();
    const f = p.frame(0.55);
    const h = hingeFixture();
    const g = h.frame(0.8);
    expect({
      contact: bits(resolveContacts2(p.topo, p.bind, f.X, f.R, p.parts, new Set(), DEFAULT_CONTACT2).positions),
      tension: bits(tensionRelax2(h.topo, h.rest, g.X, g.R, h.labels, DEFAULT_TENSION_RELAX2).positions),
    }).toEqual({ contact: 'e877c82bc8e624660d6fbddf', tension: '8924c9bc0c8610f67e056523' });
  });

  it('the default stack and the two opt-in modes over time give the recorded bits, every stage at work (determinism pin)', () => {
    // As above, for the whole default stack of engine 0.6.0, for a pose and blended over time: a forearm in contact with
    // the trunk, and the hip, shoulder and thumb of the fixture bent so that each stage has something to correct. Recorded
    // on x86-64 with Node 22, and the same with Node 24, without AVX and FMA, and in V8's interpreter; another CPU
    // architecture has not been measured. The solvers use only the operations IEEE 754 rounds exactly plus Math functions
    // that an engine may round differently, so a mismatch elsewhere is possible.
    const body = prepareBody(withStackParts(neckForearmBody('torso')));
    const at = (t: number): Float64Array => bendStackParts(forearmAt(8 * Math.sin((Math.PI * t) / 8), 6 * t), 15 * t);
    const config = deformationConfig({ temporal: 'key-blend' });
    const pose = deformPose(body, config, { name: 'f5', boneMatrices: at(5) });
    expect(pose.correctives.map((c) => c.movedVertices > 0)).toEqual([true, true, true, true]);
    const track = trackDeformer(body, config, { first: 0, last: 8, bonesAt: at });
    expect({ pose: bits(pose.positions), frame: bits(track.at(5).positions), between: bits(track.at(4.25).positions) }).toEqual({
      pose: '97c3ef8d6672f1b9600ae5f6',
      frame: '9f7c6da8655ad7662c0d29bb',
      between: '82cfd992f268baf17e0cc44c',
    });
    // The path envelope, on the same motion bent by 4° a frame instead of 15°: there the thumb ring has squeezed skin as well, so the
    // option that engine 0.7.0 gave the thumb stage shows (`strain: 'stretch'`; the bits of the pose above did not change with it).
    const gentle = (t: number): Float64Array => bendStackParts(forearmAt(8 * Math.sin((Math.PI * t) / 8), 6 * t), 4 * t);
    const own = deformationConfig({ temporal: 'path-envelope' });
    const both = structuredClone(own);
    both.correctives[1].options.strain = 'both';
    const envelope = trackDeformer(body, own, { first: 0, last: 8, bonesAt: gentle });
    expect(envelope.at(5).keys[0].envelope!.raised).toBe(3);
    expect({
      pose: bits(deformPose(body, own, { name: 'f5', boneMatrices: gentle(5) }).positions),
      withBoth: bits(deformPose(body, both, { name: 'f5', boneMatrices: gentle(5) }).positions),
      frame: bits(envelope.at(5).positions),
      between: bits(envelope.at(4.25).positions),
    }).toEqual({ pose: '4a6524ad09cb62a77c1dbb5e', withBoth: '67dac74ecfff252b25abd354', frame: '0ea2abce64d2d21903a22248', between: 'f8ce94a9131dcd0188ef44b5' });
  });

  it("skin-contact 2.1.0's head pin leaves 2.0.0's bits where no head vertex is involved (this fixture has none)", () => {
    // 2.1.0 is resolveContacts2 with the `head` part pinned (TEMPORAL.md §10.13). Here the pin is the head mask of the
    // fixture's parts (all 0), so the pinned code path must return the recorded 2.0.0 hash and the same sweep.
    const p = pressFixture();
    const pins = Uint8Array.from(p.parts, (q) => ((q as string) === 'head' ? 1 : 0));
    const f = p.frame(0.55);
    const out = resolveContacts2(p.topo, p.bind, f.X, f.R, p.parts, new Set(), DEFAULT_CONTACT2, pins).positions;
    expect(bits(out)).toBe('e877c82bc8e624660d6fbddf');
    for (let i = 0; i <= 16; i++) {
      const g = p.frame(i / 16);
      const a = resolveContacts2(p.topo, p.bind, g.X, g.R, p.parts, new Set(), DEFAULT_CONTACT2).positions;
      const b = resolveContacts2(p.topo, p.bind, g.X, g.R, p.parts, new Set(), DEFAULT_CONTACT2, pins).positions;
      expect(Buffer.from(b.buffer, b.byteOffset, b.byteLength).equals(Buffer.from(a.buffer, a.byteOffset, a.byteLength))).toBe(true);
    }
  });
});
