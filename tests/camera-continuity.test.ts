/**
 * Camera continuity (src/engines/qc/camera-continuity.ts): smooth moves of every kind give no finding, a camera that
 * jumps or is out of place for one frame gives exactly one finding at that frame, and real camera samples of testbed
 * shots (tests/fixtures/camera, sampled from the runtime without rendering) give none.
 */
import fs from 'node:fs';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { cameraContinuity, rotationAngleDeg, type CameraPose } from '../src/engines/qc/index.js';
import { cameraQc } from '../src/core/style.js';
import { ease, fbm1 } from '../src/core/math.js';
import type { EasingName } from '../src/core/schema.js';

const FPS = 30;
const N = 90;

/** a camera at `pos` looking at `target`, as the runtime builds it (Object3D.lookAt, Y up) */
function pose(pos: THREE.Vector3, target: THREE.Vector3, fovDeg = 40, rollRad = 0): CameraPose {
  const cam = new THREE.PerspectiveCamera(fovDeg);
  cam.position.copy(pos);
  cam.lookAt(target);
  if (rollRad) cam.rotateZ(rollRad);
  const q = cam.quaternion;
  return { position: [pos.x, pos.y, pos.z], quaternion: [q.x, q.y, q.z, q.w], fovDeg };
}

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** a dolly from `from` to `to` with an easing, looking at a fixed target */
const dolly = (easing: EasingName, from = V(0, 1.6, 6), to = V(0, 1.4, 2), n = N) => Array.from({ length: n }, (_v, f) => pose(from.clone().lerp(to, ease(easing, f / (n - 1))), V(0, 1.3, 0)));

/** an orbit of 120° around a centre at radius 4 */
const orbit = (n = N) =>
  Array.from({ length: n }, (_v, f) => {
    const a = THREE.MathUtils.degToRad(-60 + (120 * f) / (n - 1));
    return pose(V(Math.sin(a) * 4, 1.8, Math.cos(a) * 4), V(0, 1.2, 0));
  });

/**
 * A track rig on a subject walking at 1.4 m/s, with the runtime's documentary handheld noise (camera.ts: drift, breathing,
 * target jitter, roll) at `handheld`.
 */
const handheldTrack = (handheld: number, n = N) =>
  Array.from({ length: n }, (_v, f) => {
    const t = f / FPS;
    const subject = V(-2 + 1.4 * Math.max(0, t - 0.15), 0, 0);
    const drift = 0.028 * handheld;
    const pos = subject.clone().add(V(0.4, 1.6, 3));
    pos.x += fbm1(t * 0.55, 1) * drift;
    pos.y += fbm1(t * 0.5, 2) * drift * 0.8 + Math.sin(t * 1.6) * 0.004 * handheld;
    pos.z += fbm1(t * 0.45, 3) * drift;
    const target = subject.clone().add(V(0, 1.4, 0));
    target.x += fbm1(t * 0.35, 4) * 0.05 * handheld;
    target.y += fbm1(t * 0.3, 5) * 0.04 * handheld;
    return pose(pos, target, 40, fbm1(t * 0.4, 6) * 0.012 * handheld);
  });

const summary = (r: ReturnType<typeof cameraContinuity>) => r.findings.map((f) => `${f.quantity} ${f.kind} @${f.frame}`);

describe('camera continuity: smooth moves give no finding', () => {
  it('a linear dolly, an orbit and a handheld track', () => {
    expect(summary(cameraContinuity(dolly('linear'), { fps: FPS }))).toEqual([]);
    expect(summary(cameraContinuity(orbit(), { fps: FPS }))).toEqual([]);
    for (const h of [0.15, 0.4, 1]) expect(summary(cameraContinuity(handheldTrack(h), { fps: FPS, handheld: h })), `handheld ${h}`).toEqual([]);
  });

  it('a static camera, and moves that start or end fast (every easing an ARCHIVE camera uses)', () => {
    expect(summary(cameraContinuity(dolly('linear', V(0, 1.6, 4), V(0, 1.6, 4)), { fps: FPS }))).toEqual([]);
    // an ease-out cubic dolly starts at 3×, an ease-out expo one at about 7× its mean speed: the shot's median step alone
    // would call the first frames a jump; the steps around each step say it is a smooth move
    for (const e of ['easeOutCubic', 'easeOutExpo', 'easeInQuad', 'easeInOutSine', 'easeInOutCubic'] as const) {
      const fast = dolly(e, V(0, 1.6, 9), V(0, 1.4, 1), 45);
      const r = cameraContinuity(fast, { fps: FPS });
      expect(summary(r), e).toEqual([]);
    }
    // no ARCHIVE camera uses ease-in expo: this dolly ends at 35 m/s one metre from what it looks at, and in its last frame
    // the camera tilts 2.3°, 3.7 times the frame before: a person should look at that
    const slam = cameraContinuity(dolly('easeInExpo', V(0, 1.6, 9), V(0, 1.4, 1), 45), { fps: FPS });
    expect(summary(slam)).toEqual(['rotation jump @44']);
  });

  it('a move that is fast for the floor but smooth is not a finding; the same step alone is', () => {
    // 4 m in 0.5 s at constant speed: 0.27 m a frame, five times the 1.5 m/s floor
    const fast = Array.from({ length: 16 }, (_v, f) => pose(V(-2 + (4 * f) / 15, 1.6, 4), V(0, 1.4, 0)));
    expect(summary(cameraContinuity(fast, { fps: FPS }))).toEqual([]);
    // the same 0.27 m once, in a still shot: the camera looks at a fixed target, so its orientation jumps with it
    const still = Array.from({ length: 16 }, (_v, f) => pose(V(f < 8 ? -2 : -1.73, 1.6, 4), V(0, 1.4, 0)));
    expect(summary(cameraContinuity(still, { fps: FPS }))).toEqual(['position jump @8', 'rotation jump @8']);
  });
});

describe('camera continuity: discontinuities give exactly one finding at the right frame', () => {
  it('one teleported frame (out of place, then back) is a spike at that frame', () => {
    for (const base of [dolly('linear'), orbit(), handheldTrack(0.3)]) {
      const s = base.map((p) => ({ ...p, position: [...p.position] as [number, number, number] }));
      s[37].position[0] += 0.5;
      const r = cameraContinuity(s, { fps: FPS, handheld: 0.3 });
      expect(summary(r)).toEqual(['position spike @37']);
      expect(r.findings[0].value).toBeCloseTo(0.5, 1);
      expect(r.findings[0].humanReview).toBe(true);
    }
  });

  it('a camera that jumps and stays is one jump at the first frame after it', () => {
    const s = dolly('linear').map((p, f) => (f >= 52 ? { ...p, position: [p.position[0] + 0.3, p.position[1], p.position[2]] as [number, number, number] } : p));
    expect(summary(cameraContinuity(s, { fps: FPS }))).toEqual(['position jump @52']);
  });

  it('a one-frame 20° yaw is one rotation spike at that frame', () => {
    for (const base of [dolly('easeInOutSine'), orbit(), handheldTrack(0.5)]) {
      const s = [...base];
      const turn = new THREE.Quaternion().setFromAxisAngle(V(0, 1, 0), THREE.MathUtils.degToRad(20));
      const q = new THREE.Quaternion(...base[61].quaternion).premultiply(turn);
      s[61] = { ...base[61], quaternion: [q.x, q.y, q.z, q.w] };
      const r = cameraContinuity(s, { fps: FPS, handheld: 0.5 });
      expect(summary(r)).toEqual(['rotation spike @61']);
      expect(r.findings[0].value).toBeCloseTo(20, 0);
    }
  });

  it('a one-frame field-of-view change is one fov spike; a lens that changes and stays is one fov jump', () => {
    const s = dolly('linear').map((p, f) => (f === 20 ? { ...p, fovDeg: p.fovDeg + 5 } : p));
    expect(summary(cameraContinuity(s, { fps: FPS }))).toEqual(['fov spike @20']);
    const z = dolly('linear').map((p, f) => (f >= 70 ? { ...p, fovDeg: p.fovDeg - 2 } : p));
    expect(summary(cameraContinuity(z, { fps: FPS }))).toEqual(['fov jump @70']);
  });

  it('a `step` easing makes the camera cut inside the shot: one jump at the last frame', () => {
    const s = dolly('step', V(0, 1.6, 6), V(0, 1.4, 2), 40);
    expect(summary(cameraContinuity(s, { fps: FPS }))).toEqual(['position jump @39']);
  });

  it('the first and the last frame: a jump right after frame 0 or into the last frame is found', () => {
    const a = dolly('linear').map((p, f) => (f === 0 ? { ...p, position: [p.position[0], p.position[1] + 0.4, p.position[2]] as [number, number, number] } : p));
    expect(summary(cameraContinuity(a, { fps: FPS }))).toEqual(['position jump @1']);
    const b = dolly('linear').map((p, f) => (f === N - 1 ? { ...p, position: [p.position[0], p.position[1] + 0.4, p.position[2]] as [number, number, number] } : p));
    expect(summary(cameraContinuity(b, { fps: FPS }))).toEqual([`position jump @${N - 1}`]);
  });
});

describe('camera continuity: the noise a shot asks for raises the floor', () => {
  // a one-frame excursion of a static camera of 7 cm and 1.4°: above the bare floors at 30 fps (5 cm, 1°), below the
  // floors with post.shake 1 (10 cm, 2.67°)
  const still = Array.from({ length: 30 }, () => pose(V(0, 1.6, 4), V(0, 1.4, 0)));
  const bumped = still.map((p, f) => {
    if (f !== 12) return p;
    const q = new THREE.Quaternion(...p.quaternion).premultiply(new THREE.Quaternion().setFromAxisAngle(V(0, 1, 0), THREE.MathUtils.degToRad(1.4)));
    return { ...p, position: [p.position[0] + 0.07, p.position[1], p.position[2]] as [number, number, number], quaternion: [q.x, q.y, q.z, q.w] as [number, number, number, number] };
  });

  it('without shake the excursion is a finding of position and of rotation', () => {
    expect(summary(cameraContinuity(bumped, { fps: FPS }))).toEqual(['position spike @12', 'rotation spike @12']);
  });

  it('post.shake at that frame (per frame or for the shot) raises the floors above it', () => {
    const shake = Array.from({ length: 30 }, (_v, f) => (f >= 10 && f <= 14 ? 1 : 0));
    expect(summary(cameraContinuity(bumped, { fps: FPS, shake }))).toEqual([]);
    expect(summary(cameraContinuity(bumped, { fps: FPS, shake: 1 }))).toEqual([]);
    // shake elsewhere in the shot does not hide it
    const elsewhere = Array.from({ length: 30 }, (_v, f) => (f >= 20 ? 1 : 0));
    expect(summary(cameraContinuity(bumped, { fps: FPS, shake: elsewhere }))).toEqual(['position spike @12', 'rotation spike @12']);
  });

  it('handheld raises the floors by its own (smaller) allowance', () => {
    const r = cameraContinuity(still, { fps: FPS, handheld: 1 });
    expect(r.floors.position).toBeCloseTo((cameraQc.positionFloor + cameraQc.handheldPosition) / FPS, 4);
    expect(r.floors.rotation).toBeCloseTo((cameraQc.rotationFloor + cameraQc.handheldRotation) / FPS, 4);
    expect(r.floors.fov).toBeCloseTo(cameraQc.fovFloor / FPS, 4);
  });
});

describe('camera continuity: real camera samples of testbed shots', () => {
  const fixture = JSON.parse(fs.readFileSync('tests/fixtures/camera/testbed-camera-samples.json', 'utf8')) as {
    shots: Record<string, { fps: number; handheld: number; rig: string; frames: CameraPose[] }>;
  };

  it('a dolly, an orbit and a handheld dolly sampled from the runtime give no finding', () => {
    const shots = Object.entries(fixture.shots);
    expect(shots.map(([, s]) => s.rig).sort()).toEqual(['dolly', 'dolly', 'orbit']);
    for (const [id, s] of shots) {
      const r = cameraContinuity(s.frames, { fps: s.fps, handheld: s.handheld });
      expect(summary(r), id).toEqual([]);
      expect(r.frames).toBe(s.frames.length);
      // the largest real step is far below its floor (calibration margin, see cameraQc)
      expect(r.steps.position.max, id).toBeLessThan(r.floors.position / 4);
      expect(r.steps.rotation.max, id).toBeLessThan(r.floors.rotation / 4);
    }
  });

  it('the same samples with one frame pushed 0.5 m give exactly that finding', () => {
    const [id, s] = Object.entries(fixture.shots).find(([, x]) => x.handheld > 0)!;
    const frames = s.frames.map((p, f) => (f === 30 ? { ...p, position: [p.position[0], p.position[1], p.position[2] + 0.5] as [number, number, number] } : p));
    expect(summary(cameraContinuity(frames, { fps: s.fps, handheld: s.handheld })), id).toEqual(['position spike @30']);
  });
});

describe('camera continuity: input', () => {
  it('measures small rotations precisely', () => {
    const a = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.1, 0.2, 0.3));
    const b = a.clone().premultiply(new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), THREE.MathUtils.degToRad(0.001)));
    expect(rotationAngleDeg([a.x, a.y, a.z, a.w], [b.x, b.y, b.z, b.w])).toBeCloseTo(0.001, 7);
    // q and −q are the same orientation
    expect(rotationAngleDeg([a.x, a.y, a.z, a.w], [-a.x, -a.y, -a.z, -a.w])).toBeCloseTo(0, 9);
  });

  it('refuses a missing frame rate and non-finite samples; no samples, no findings', () => {
    expect(() => cameraContinuity(dolly('linear'), { fps: 0 })).toThrow(/fps/);
    const bad = dolly('linear');
    bad[3] = { ...bad[3], fovDeg: Number.NaN };
    expect(() => cameraContinuity(bad, { fps: FPS })).toThrow(/sample 3/);
    expect(cameraContinuity([], { fps: FPS }).findings).toEqual([]);
    expect(cameraContinuity(dolly('linear').slice(0, 1), { fps: FPS }).findings).toEqual([]);
  });

  it('refuses a non-finite frame rate, handheld, shake or limit instead of finding nothing', () => {
    // a NaN or infinite allowance makes every floor NaN or infinite, and a comparison with it is never true: the check
    // would pass a camera that jumps. Each of these used to return no finding for this 0.5 m pop.
    const popped = dolly('linear').map((p, f) => (f === 37 ? { ...p, position: [p.position[0] + 0.5, p.position[1], p.position[2]] as [number, number, number] } : p));
    expect(summary(cameraContinuity(popped, { fps: FPS }))).toEqual(['position spike @37']);
    expect(() => cameraContinuity(popped, { fps: Number.POSITIVE_INFINITY })).toThrow(/fps/);
    expect(() => cameraContinuity(popped, { fps: FPS, handheld: Number.NaN })).toThrow(/handheld/);
    expect(() => cameraContinuity(popped, { fps: FPS, handheld: Number.POSITIVE_INFINITY })).toThrow(/handheld/);
    expect(() => cameraContinuity(popped, { fps: FPS, shake: Number.NaN })).toThrow(/shake/);
    expect(() => cameraContinuity(popped, { fps: FPS, shake: popped.map((_p, f) => (f === 37 ? Number.NaN : 0)) })).toThrow(/shake at frame 37/);
    expect(() => cameraContinuity(popped, { fps: FPS, limits: { ...cameraQc, stepRatio: Number.NaN } })).toThrow(/stepRatio/);
    expect(() => cameraContinuity(popped, { fps: FPS, limits: { ...cameraQc, positionFloor: Number.POSITIVE_INFINITY } })).toThrow(/positionFloor/);
  });
});
