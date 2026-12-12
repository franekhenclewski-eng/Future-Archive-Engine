import { describe, expect, it } from 'vitest';
import {
  CORRECTIVES,
  DEFAULT_CORRECTIVES,
  DEFAULT_JOINT_VOLUME,
  JOINT_VOLUME_ID,
  JOINT_VOLUME_VERSION,
  jointPatchData,
  jointVolume,
  volumeAbout,
  type JointVolumeOptions,
} from '../src/engines/deformation/index.js';
import { meshTopology } from '../src/engines/deformation/topology.js';

/** A closed UV sphere (outward faces) of radius r about the origin: quads between rings, triangles at the poles. */
function sphere(r: number, rings = 10, segments = 16): { positions: Float64Array; faces: number[][] } {
  const p: number[] = [0, 0, r];
  for (let i = 1; i < rings; i++) {
    const th = (Math.PI * i) / rings;
    for (let j = 0; j < segments; j++) {
      const ph = (2 * Math.PI * j) / segments;
      p.push(r * Math.sin(th) * Math.cos(ph), r * Math.sin(th) * Math.sin(ph), r * Math.cos(th));
    }
  }
  p.push(0, 0, -r);
  const ring = (i: number, j: number): number => 1 + (i - 1) * segments + (j % segments);
  const bottom = 1 + (rings - 1) * segments;
  const faces: number[][] = [];
  for (let j = 0; j < segments; j++) faces.push([0, ring(1, j), ring(1, j + 1)]);
  for (let i = 1; i < rings - 1; i++) for (let j = 0; j < segments; j++) faces.push([ring(i, j), ring(i + 1, j), ring(i + 1, j + 1), ring(i, j + 1)]);
  for (let j = 0; j < segments; j++) faces.push([ring(rings - 1, j), bottom, ring(rings - 1, j + 1)]);
  return { positions: Float64Array.from(p), faces };
}

/** Row-major 4×4 bone matrices: identity rotation, head at the given points. */
function matrices(heads: readonly (readonly [number, number, number])[], rot: readonly number[] = [1, 0, 0, 0, 1, 0, 0, 0, 1]): Float64Array {
  const M = new Float64Array(heads.length * 16);
  heads.forEach(([x, y, z], b) => {
    M.set([rot[0], rot[1], rot[2], x, rot[3], rot[4], rot[5], y, rot[6], rot[7], rot[8], z, 0, 0, 0, 1], b * 16);
  });
  return M;
}

/** A one-joint body: the sphere is the left shoulder patch, fully weighted to upperarm01.L (head at the origin). */
function shoulderBody() {
  const { positions, faces } = sphere(0.1);
  const nv = positions.length / 3;
  const bones = ['clavicle.L', 'upperarm01.L'];
  const rest = matrices([
    [0, 0, 0.2],
    [0, 0, 0],
  ]);
  const weights = { stride: 1, index: new Int32Array(nv).fill(1), value: new Float64Array(nv).fill(1) };
  const faceBone = new Int32Array(faces.length).fill(1);
  const topo = meshTopology(nv, faces);
  const { patches, skipped } = jointPatchData({ faces, faceBone, bones, rest, bind: positions, weights }, ['shoulder']);
  return { positions, faces, topo, patches, skipped, rest };
}

const scaled = (X: Float64Array, s: number): Float64Array => X.map((x) => x * s);
const opts = (o: Partial<JointVolumeOptions> = {}): JointVolumeOptions => ({ ...DEFAULT_JOINT_VOLUME, joints: ['shoulder'], ...o });
const maxDelta = (A: ArrayLike<number>, B: ArrayLike<number>): number => {
  let m = 0;
  for (let i = 0; i < A.length; i += 3) m = Math.max(m, Math.hypot(A[i] - B[i], A[i + 1] - B[i + 1], A[i + 2] - B[i + 2]));
  return m;
};

describe('joint-volume corrective', () => {
  it('is registered but not part of the validation default stack', () => {
    expect(CORRECTIVES[JOINT_VOLUME_ID]?.version).toBe(JOINT_VOLUME_VERSION);
    expect(DEFAULT_CORRECTIVES.map((c) => c.id)).not.toContain(JOINT_VOLUME_ID);
    expect(DEFAULT_JOINT_VOLUME.direction).toBe('loss');
  });

  it('builds a patch per present side and lists the missing side; unknown joints throw', () => {
    const { patches, skipped } = shoulderBody();
    expect(patches.map((p) => p.name)).toEqual(['shoulder.L']);
    expect(patches[0].bindVolume).toBeGreaterThan(0);
    expect(skipped).toEqual(['shoulder.R: bones not in the rig']);
    const { positions, faces, rest } = shoulderBody();
    expect(() =>
      jointPatchData(
        {
          faces,
          faceBone: new Int32Array(faces.length),
          bones: ['upperarm01.L'],
          rest,
          bind: positions,
          weights: { stride: 1, index: new Int32Array(positions.length / 3), value: new Float64Array(positions.length / 3) },
        },
        ['elbowz'],
      ),
    ).toThrow(/unknown joint "elbowz"/);
  });

  it('leaves the bind pose and a rigidly moved patch unchanged', () => {
    const { positions, topo, patches, skipped, rest } = shoulderBody();
    const r = jointVolume(topo, patches, skipped, positions, rest, opts());
    expect(maxDelta(r.positions, positions)).toBe(0);
    expect(r.joints[0].before).toBe(0);
    expect(r.skipped).toEqual(skipped);
    // rotate 90° about x and translate, the patch and its bone together: e stays 0 (to rounding), no correction
    const rot = [1, 0, 0, 0, 0, -1, 0, 1, 0];
    const t: [number, number, number] = [0.3, -0.2, 1.1];
    const moved = new Float64Array(positions.length);
    for (let i = 0; i < positions.length; i += 3) {
      const [x, y, z] = [positions[i], positions[i + 1], positions[i + 2]];
      moved[i] = x + t[0];
      moved[i + 1] = -z + t[1];
      moved[i + 2] = y + t[2];
    }
    const bones = matrices([[0, 0, 0], t], rot);
    const m = jointVolume(topo, patches, skipped, moved, bones, opts());
    expect(Math.abs(m.joints[0].before)).toBeLessThan(1e-12);
    expect(maxDelta(m.positions, moved)).toBeLessThan(1e-12);
  });

  it('restores a collapse toward the soft-threshold target', () => {
    const { positions, topo, patches, skipped, rest } = shoulderBody();
    const o = opts({ maxOffset: 1 });
    const r = jointVolume(topo, patches, skipped, scaled(positions, 0.8), rest, o);
    const e = r.joints[0].before;
    expect(e).toBeCloseTo(0.8 ** 3 - 1, 12);
    const target = e + o.gain * (-e - o.deadband);
    // two secant steps (the default) leave 1.7e-4 of the bind volume; more steps converge to the smooth clamp's residue
    expect(Math.abs(r.joints[0].after - target)).toBeLessThan(5e-4);
    const r5 = jointVolume(topo, patches, skipped, scaled(positions, 0.8), rest, { ...o, refine: 5 });
    expect(Math.abs(r5.joints[0].after - target)).toBeLessThan(5e-5);
    expect(r.joints[0].offset).toBeGreaterThan(0);
    // the measured volume after equals the reported one
    const after = volumeAbout(r.positions, patches[0].tris, 0, 0, 0) / patches[0].bindVolume - 1;
    expect(after).toBeCloseTo(r.joints[0].after, 12);
  });

  it("leaves gains alone in 'loss' mode and removes them in 'both' mode", () => {
    const { positions, topo, patches, skipped, rest } = shoulderBody();
    const grown = scaled(positions, 1.1);
    const loss = jointVolume(topo, patches, skipped, grown, rest, opts());
    expect(maxDelta(loss.positions, grown)).toBe(0);
    const both = jointVolume(topo, patches, skipped, grown, rest, opts({ direction: 'both', maxOffset: 1 }));
    const e = both.joints[0].before;
    expect(e).toBeGreaterThan(0.3);
    const target = e - 0.6 * (e - 0.03);
    expect(Math.abs(both.joints[0].after - target)).toBeLessThan(5e-4);
    expect(both.joints[0].offset).toBeLessThan(0);
  });

  it('is continuous across the deadband (no step where the correction starts)', () => {
    const { positions, topo, patches, skipped, rest } = shoulderBody();
    // e = s³ − 1 sweeps from −0.0261 to −0.0349 across the deadband at −0.03
    const offsets: number[] = [];
    for (let s = 0.9912; s >= 0.9882; s -= 0.00005) offsets.push(jointVolume(topo, patches, skipped, scaled(positions, s), rest, opts()).joints[0].offset);
    expect(offsets[0]).toBe(0);
    expect(offsets[offsets.length - 1]).toBeGreaterThan(0);
    let jump = 0;
    for (let i = 1; i < offsets.length; i++) jump = Math.max(jump, Math.abs(offsets[i] - offsets[i - 1]));
    // the step in s is 5e-5 (5 µm on a 0.1 m radius); the offset moves by a fraction of that, never by a jump
    expect(jump).toBeLessThan(5e-6);
    for (let i = 1; i < offsets.length; i++) expect(offsets[i]).toBeGreaterThanOrEqual(offsets[i - 1] - 1e-15);
  });

  it('bounds the displacement by maxOffset (smooth clamp)', () => {
    const { positions, topo, patches, skipped, rest } = shoulderBody();
    const input = scaled(positions, 0.5);
    const r = jointVolume(topo, patches, skipped, input, rest, opts({ maxOffset: 0.012 }));
    expect(r.joints[0].offset).toBeGreaterThan(0.01);
    expect(r.joints[0].offset).toBeLessThanOrEqual(0.012);
    expect(maxDelta(r.positions, input)).toBeLessThanOrEqual(0.012 + 1e-12);
    // the clamp under-delivers: some collapse remains, honestly reported
    expect(r.joints[0].after).toBeLessThan(r.joints[0].before + 0.6 * (-r.joints[0].before - 0.03));
  });
});
