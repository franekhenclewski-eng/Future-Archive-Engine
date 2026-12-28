/**
 * The opt-in face, eye and oral correction profile (FACE_CORRECTIONS, appearance_gen.py): off by default, its values,
 * the parameters appearance_gen.py reads and the gating of every correction on the profile. The rig behaviour (lid
 * follow, its signed measurement, axis_for, head_export's eye drivers) is tested in Blender:
 * tests/face-corrections-blender.test.ts. docs/character-system/HEAD_AND_FACE_GENERATION.md, "Face, eye and oral
 * corrections".
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  FACE_CORRECTION_PROFILES,
  FACE_CORRECTIONS,
  appearanceChecks,
  appearanceFingerprint,
  appearanceIssues,
  appearanceLayers,
  appearanceRequest,
  appearanceRequestHash,
  type AppearanceSpec,
  type BodyRef,
} from '../src/engines/character/system/appearance.js';
import { lookApprovalKey } from '../src/engines/character/look-approval.js';
import { IRIS_RANGES } from '../src/engines/character-detail/iris.js';
import { EYE_CONTRACT } from '../src/engines/character-detail/rig-contracts.js';

const BODY: BodyRef = { id: 'bench-03', generatorVersion: '1.3.0', geometryHash: 'abc', request: { id: 'bench-03' }, factors: {} };
const LOOK: AppearanceSpec = { id: 'look', items: ['male_worksuit01', 'shoes02', 'short02'], skin: 'young_caucasian_male', eyes: 'brown', colours: { hair: '#3B2A20' } };
const PROFILE = 'face-eye-oral@1.1.0' as const;
const WITH: AppearanceSpec = { ...LOOK, corrections: PROFILE };
const ITEMS = { items: { male_worksuit01: { geometryHash: 'g1' }, shoes02: { geometryHash: 'g2' }, short02: { geometryHash: 'h1' } } } as never;
const CHARACTER = JSON.parse(fs.readFileSync('config/characters/testbed/testbed-operator-athletic.json', 'utf8')) as unknown;
/**
 * A request's hash under appearance 0.5.0, the version the hashes pinned below were released with: a new version moves
 * every request hash, by design, so the pins say that nothing but the version moved it.
 */
const releasedHash = (look: AppearanceSpec) => appearanceRequestHash({ ...appearanceRequest(look, BODY), version: '0.5.0' });
const GEN = fs.readFileSync('src/engines/character/generation/blender/appearance_gen.py', 'utf8');

/** The body of a top-level or nested Python `def name(...)`, up to the next line indented as far or less. */
function pyFunction(src: string, name: string): string {
  const lines = src.split('\n');
  const start = lines.findIndex((l) => new RegExp(`^\\s*def ${name}\\(`).test(l));
  if (start < 0) throw new Error(`no def ${name}`);
  const indent = /^\s*/.exec(lines[start]!)![0].length;
  let end = start + 1;
  while (end < lines.length && (lines[end]!.trim() === '' || /^\s*/.exec(lines[end]!)![0].length > indent)) end++;
  return lines.slice(start, end).join('\n');
}

describe('face, eye and oral corrections: off by default', () => {
  it('without a profile the request hash, the fingerprint, its layers and the look-approval key are those of the code before the profile', () => {
    // pinned from the code before the profile existed (commit 5db5f42): a character without `corrections` must keep
    // every key it had, so its built files, its fingerprint and any approval recorded for it stay valid
    const req = appearanceRequest(LOOK, BODY);
    expect(req.corrections).toBeUndefined();
    expect(releasedHash(LOOK)).toBe('36b6e56ea894b332');
    expect(appearanceFingerprint({ ...req, requestHash: releasedHash(LOOK) }, ITEMS)).toBe('89e584320d155b43');
    expect(appearanceLayers(req, ITEMS)).toEqual({ geometry: '0fec65bec8514cd6', look: '789bacbab70c4404' });
    // df57589f54d4ecf5 until appearance 0.5.0: the key names the appearance version, and 0.5.1 changed nothing else in it
    expect(lookApprovalKey(CHARACTER, LOOK)).toBe('30bbccce400e9f39');
    expect(req.surfaces.lashes?.tint).toBeUndefined();
  });

  it('a profile is carried in the request and moves the request hash, both fingerprint layers and the approval key', () => {
    const plain = appearanceRequest(LOOK, BODY);
    const req = appearanceRequest(WITH, BODY);
    expect(req.corrections).toEqual(FACE_CORRECTIONS[PROFILE]);
    // a copy: a caller editing the request cannot change the profile table
    expect(req.corrections).not.toBe(FACE_CORRECTIONS[PROFILE]);
    expect(req.requestHash).not.toBe(plain.requestHash);
    expect(appearanceFingerprint(req, ITEMS)).not.toBe(appearanceFingerprint(plain, ITEMS));
    const [a, b] = [appearanceLayers(plain, ITEMS), appearanceLayers(req, ITEMS)];
    expect(b.geometry).not.toBe(a.geometry);
    expect(b.look).not.toBe(a.look);
    expect(lookApprovalKey(CHARACTER, WITH)).not.toBe(lookApprovalKey(CHARACTER, LOOK));
  });

  it('the lashes take the hair colour only with the profile (as the brows always do)', () => {
    const req = appearanceRequest(WITH, BODY);
    expect(req.surfaces.lashes?.tint).toEqual({ method: 'luminance', colours: ['#3b2a20'] });
    expect(req.surfaces.brows?.tint).toEqual(req.surfaces.lashes?.tint);
    expect(appearanceRequest({ ...WITH, colours: undefined }, BODY).surfaces.lashes?.tint).toBeUndefined();
  });

  it('refuses an unknown profile', () => {
    expect(appearanceIssues({ ...LOOK, corrections: 'face-eye-oral@9.9.9' as never })).toEqual([`unknown correction profile face-eye-oral@9.9.9 (known: ${FACE_CORRECTION_PROFILES.join(', ')})`]);
    expect(() => appearanceRequest({ ...LOOK, corrections: 'nope' as never }, BODY)).toThrow(/unknown correction profile/);
    expect(appearanceIssues(WITH)).toEqual([]);
  });

  it('the profile values are inside the ranges they correct to', () => {
    for (const id of FACE_CORRECTION_PROFILES) {
      const c = FACE_CORRECTIONS[id];
      expect(c.profile).toBe(id);
      // adult eyeball radius 10.5–13.5 mm (the character-detail eyes check); the target well inside it: the check
      // rounds to 0.01 mm, and 1.0.0's target was the end of the range itself
      expect(c.eyeballRadiusMm[0]).toBeGreaterThanOrEqual(10.5);
      expect(c.eyeballRadiusMm[1]).toBeLessThanOrEqual(13.5);
      expect(c.eyeballRadiusMm[0]).toBeLessThan(c.eyeballRadiusMm[1]);
      expect(c.eyeballTargetMm).toBeGreaterThanOrEqual(c.eyeballRadiusMm[0] + 0.25);
      expect(c.eyeballTargetMm).toBeLessThanOrEqual(c.eyeballRadiusMm[1] - 0.25);
      expect(c.outerShell.gapMm).toBeGreaterThan(0);
      expect(c.outerShell.bandDeg).toBeGreaterThanOrEqual(40); // outside the cornea cap the eyes check leaves out
      expect(c.lidLining.clearanceMm).toBeGreaterThan(0);
      // the lining sweep covers at least the look states the detail check validates (yaw ±20°, pitch ±15°) and stays
      // inside the rig contract's comfortable gaze range
      expect(c.lidLining.sweep.yawDeg).toBeGreaterThanOrEqual(20);
      expect(c.lidLining.sweep.yawDeg).toBeLessThanOrEqual(EYE_CONTRACT.ranges.eyeYaw.max);
      expect(c.lidLining.sweep.pitchDeg).toBeGreaterThanOrEqual(15);
      expect(c.lidLining.sweep.pitchDeg).toBeLessThanOrEqual(EYE_CONTRACT.ranges.eyePitch.max);
      for (const a of [20, 15]) expect(a % c.lidLining.sweep.stepDeg).toBe(0);
      for (const lid of [c.lidFollow.upper, c.lidFollow.lower])
        for (const f of [lid.up, lid.down]) {
          expect(f).toBeGreaterThanOrEqual(0);
          expect(f).toBeLessThanOrEqual(1);
        }
      expect(c.browSkin.innerMm).toBeLessThan(c.browSkin.outerMm);
      expect(c.mouthPocket.innerMm).toBeLessThan(c.mouthPocket.outerMm);
      expect(c.bite.lowerBackMm).toBeGreaterThan(0);
      expect(c.bite.pitchStepDeg).toBeGreaterThan(0);
      expect(c.bite.maxPitchDeg).toBeGreaterThanOrEqual(c.bite.pitchStepDeg);
      const brown = IRIS_RANGES.brown!;
      expect(c.brownEye.hueDeg).toBeGreaterThanOrEqual(brown.hue[0]);
      expect(c.brownEye.hueDeg).toBeLessThanOrEqual(brown.hue[1]);
      expect(c.brownEye.saturationScale).toBeGreaterThan(0);
      expect(c.brownEye.saturationScale).toBeLessThanOrEqual(1);
      for (const s of c.tongue.scale) expect(s).toBeLessThanOrEqual(1);
      expect(c.tongue.step).toBeLessThan(1);
    }
  });

  it('the profile table is frozen all the way down: no caller can change a profile in place', () => {
    const p = FACE_CORRECTIONS[PROFILE];
    expect(Object.isFrozen(FACE_CORRECTIONS)).toBe(true);
    expect(Object.isFrozen(p.lidFollow.upper)).toBe(true);
    expect(Object.isFrozen(p.eyeballRadiusMm)).toBe(true);
    expect(() => {
      (p.lidFollow.upper as { up: number }).up = 2;
    }).toThrow(TypeError);
    expect(() => {
      (p.tongue.scale as number[])[0] = 2;
    }).toThrow(TypeError);
    expect(p.lidFollow.upper.up).toBeLessThanOrEqual(1);
    // the request gets a mutable copy
    const req = appearanceRequest(WITH, BODY);
    req.corrections!.lidFollow.upper.up = 0.5;
    expect(FACE_CORRECTIONS[PROFILE].lidFollow.upper.up).not.toBe(0.5);
  });

  it('body.unchanged: a body vertex moved by the profile (lid lining) is accepted with the profile only', () => {
    const base = { items: {}, body: { geometryHash: 'abc', generatorVersion: '1.3.0', unchanged: true } } as never;
    const moved = { items: {}, body: { geometryHash: 'abc', generatorVersion: '1.3.0', unchanged: false } } as never;
    const plain = appearanceRequest(LOOK, BODY);
    const req = appearanceRequest(WITH, BODY);
    const body = (r: ReturnType<typeof appearanceChecks>) => r.find((x) => x.id === 'body.unchanged')!;
    // without a profile: as before (the hash decides; an unchanged body passes)
    expect(body(appearanceChecks(plain, base))).toEqual({ id: 'body.unchanged', measured: 1, limit: 'geometry hash abc', pass: true });
    expect(body(appearanceChecks(plain, moved)).pass).toBe(false);
    expect(body(appearanceChecks(req, moved))).toMatchObject({ measured: 0, pass: true });
    expect(body(appearanceChecks(req, { ...(moved as object), body: { geometryHash: 'xyz', generatorVersion: '1.3.0', unchanged: false } } as never)).pass).toBe(false);
  });
});

describe('appearance_gen.py applies the profile (source contract)', () => {
  it('reads every parameter the request carries, under the names the request uses', () => {
    const p = FACE_CORRECTIONS[PROFILE];
    // lashesFollowHair is applied in the request (the lash tint), not in Blender
    for (const k of Object.keys(p).filter((k) => k !== 'lashesFollowHair')) expect(GEN, k).toContain(`'${k}'`);
    const nested: Array<[string, object, string]> = [
      ['bite', p.bite, "b['"],
      ['tongue', p.tongue, "['tongue']['"],
      ['brownEye', p.brownEye, "['brownEye']['"],
      ['outerShell', p.outerShell, "sh['"],
      ['lidLining', p.lidLining, "lc['"],
      ['lidLining.sweep', p.lidLining.sweep, "sw['"],
      ['browSkin', p.browSkin, "bc['"],
      ['mouthPocket', p.mouthPocket, "mc['"],
    ];
    for (const [name, obj, prefix] of nested) for (const k of Object.keys(obj)) expect(GEN, `${name}.${k}`).toContain(`${prefix}${k}']`);
    // lidFollow.{upper,lower}.{up,down}: read per lid part
    expect(GEN).toContain("c['lidFollow'][part]['up'], c['lidFollow'][part]['down']");
    expect(GEN).toContain("c['eyeballTargetMm']");
  });

  it('every correction runs only when the request names a profile', () => {
    const main = pyFunction(GEN, 'main');
    const lines = main.split('\n');
    for (const call of [
      'correct_eyes(',
      'correct_bite(',
      'correct_tongue(',
      'correct_lid_lining(',
      'correct_mouth_pocket(',
      'lid_follow(',
      'correct_brow_skin(',
      'socket_pull(',
      'measure_lid_follow(',
      'brown_eye_image(',
      'zero_hair_jaw(',
    ]) {
      const at = lines.findIndex((l) => l.includes(call) && !/^\s*def /.test(l));
      expect(at, call).toBeGreaterThan(0);
      // one of the blocks enclosing the call (each less indented than the one inside it) is gated on the profile
      const enclosing: string[] = [];
      let indent = /^\s*/.exec(lines[at]!)![0].length;
      for (let k = at - 1; k >= 0 && indent > 4; k--) {
        const l = lines[k]!;
        if (l.trim() === '') continue;
        const ind = /^\s*/.exec(l)![0].length;
        if (ind < indent) {
          enclosing.push(l.trim());
          indent = ind;
        }
      }
      expect(
        enclosing.some((l) => /^if (corr\b|brown_fix\b)/.test(l)),
        `${call} under ${JSON.stringify(enclosing)}`,
      ).toBe(true);
    }
    expect(main).toMatch(/brown_fix = bool\(corr\) and/);
    expect(main).toMatch(/\*\*\(\{'corrections': corrections\} if corr else \{\}\)/);
  });
});

/**
 * face-eye-oral@1.2.0 (round H): 1.1.0 made 65° side close-ups worse (a red or dark band nasal of the iris, lash tips
 * through the lifted upper lid, a slit in side down-gaze). 1.2.0 puts the lashes on the skin's weights and opens the
 * down-gaze lid follow; 1.1.0 must stay as released.
 */
describe('face-eye-oral@1.2.0: side-view fixes, 1.1.0 kept', () => {
  const V11 = FACE_CORRECTIONS['face-eye-oral@1.1.0'];
  const V12 = FACE_CORRECTIONS['face-eye-oral@1.2.0' as keyof typeof FACE_CORRECTIONS];

  it('1.2.0 is a known profile and 1.1.0 is unchanged (same parameters, same request hash as released)', () => {
    expect(FACE_CORRECTION_PROFILES).toContain('face-eye-oral@1.2.0');
    expect(V12).toBeDefined();
    expect(appearanceIssues({ ...LOOK, corrections: 'face-eye-oral@1.2.0' as never })).toEqual([]);
    expect(V11.lidFollow).toEqual({ upper: { up: 0.7, down: 0.6 }, lower: { up: 0.2, down: 0.25 } });
    expect(V11.lashSkinWeights).toBeUndefined();
    // pinned from 2fd0d5c (1.1.0 as merged): adding 1.2.0 must not move a 1.1.0 character's request
    expect(releasedHash(WITH)).toBe('ecefa899653d9e49');
  });

  it('1.2.0 differs from 1.1.0 only in the side-view fixes', () => {
    const { profile: _a, lidFollow: lf12, lashSkinWeights, ...rest12 } = V12;
    const { profile: _b, lidFollow: lf11, ...rest11 } = V11;
    expect(rest12).toEqual(rest11);
    expect(lashSkinWeights).toBe(true);
    // up-gaze unchanged; in down-gaze the upper lid drops less and the lower lid follows more: the aperture stays open
    expect(lf12.upper.up).toBe(lf11.upper.up);
    expect(lf12.lower.up).toBe(lf11.lower.up);
    expect(lf12.upper.down).toBeLessThan(lf11.upper.down);
    expect(lf12.lower.down).toBeGreaterThan(lf11.lower.down);
    expect(lf12.lower.down).toBeLessThan(lf12.upper.down);
  });

  it('appearance_gen.py runs the lash weights only with a profile that asks for them, before the lining sweep', () => {
    expect(GEN).toContain("corr.get('lashSkinWeights')");
    const main = pyFunction(GEN, 'main');
    const lines = main.split('\n');
    for (const [call, gate] of [['lash_skin_weights(', "if corr.get('lashSkinWeights')"]] as const) {
      const at = lines.findIndex((l) => l.includes(call) && !/^\s*def /.test(l));
      expect(at, call).toBeGreaterThan(0);
      expect(lines[at - 1]!.trim().startsWith(gate), call).toBe(true);
      // inside the `if corr:` block
      const ind = /^\s*/.exec(lines[at - 1]!)![0].length;
      let k = at - 2;
      while (k >= 0 && (lines[k]!.trim() === '' || /^\s*/.exec(lines[k]!)![0].length >= ind)) k--;
      expect(lines[k]!.trim(), call).toBe('if corr:');
    }
    // the lash weights before the lining sweep, which moves the lashes with the skin it pushes out
    const order = ['lash_skin_weights(', 'correct_lid_lining('].map((c) => lines.findIndex((l) => l.includes(c) && !/^\s*def /.test(l)));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
});

/**
 * face-eye-oral@1.3.0 (round I): the band nasal of the iris in 65° side close-ups is the eye-socket lining (its own UV
 * island, painted red in the MakeHuman skins, dark brown on darker ones) seen past the edge of the 13 mm eyeball. 1.3.0
 * is 1.2.0 with that lining on a skin-coloured material slot; 1.1.0 and 1.2.0 must stay as released.
 */
describe('face-eye-oral@1.3.0: the socket lining coloured from the skin, 1.1.0 and 1.2.0 kept', () => {
  const V12 = FACE_CORRECTIONS['face-eye-oral@1.2.0'];
  const V13 = FACE_CORRECTIONS['face-eye-oral@1.3.0' as keyof typeof FACE_CORRECTIONS];

  it('1.3.0 is a known profile; 1.1.0 and 1.2.0 keep their released request hashes', () => {
    expect(FACE_CORRECTION_PROFILES).toContain('face-eye-oral@1.3.0');
    expect(V13).toBeDefined();
    expect(appearanceIssues({ ...LOOK, corrections: 'face-eye-oral@1.3.0' as never })).toEqual([]);
    // pinned from 1bd7050 (1.1.0 and 1.2.0 as merged): adding 1.3.0 must not move their characters' requests
    expect(releasedHash({ ...LOOK, corrections: 'face-eye-oral@1.1.0' })).toBe('ecefa899653d9e49');
    expect(releasedHash({ ...LOOK, corrections: 'face-eye-oral@1.2.0' })).toBe('c6d2b773bb0e5318');
    expect(V12.socketSkin).toBeUndefined();
    expect(FACE_CORRECTIONS['face-eye-oral@1.1.0'].socketSkin).toBeUndefined();
    // no profile: the request is the one from before any profile existed
    expect(releasedHash(LOOK)).toBe('36b6e56ea894b332');
  });

  it('1.3.0 differs from 1.2.0 only in socketSkin, whose values select the lining and darken the skin a little', () => {
    const { profile: _a, socketSkin, ...rest13 } = V13;
    const { profile: _b, ...rest12 } = V12;
    expect(rest13).toEqual(rest12);
    expect(socketSkin).toBeDefined();
    const s = socketSkin!;
    // the lining of the 15.4 mm socket around the 13 mm eye lies 2–4 mm off the eye; the colour sample is skin outside it
    expect(s.reachMm).toBeGreaterThanOrEqual(4);
    expect(s.reachMm).toBeLessThanOrEqual(s.sampleMm[0]);
    expect(s.sampleMm[0]).toBeLessThan(s.sampleMm[1]);
    expect(s.facingCos).toBeGreaterThan(0.5);
    expect(s.facingCos).toBeLessThan(1);
    expect(s.darken).toBeGreaterThan(0);
    expect(s.darken).toBeLessThan(0.5);
  });

  it('appearance_gen.py colours the socket only with a profile that asks for it, from the skin material, after it exists', () => {
    expect(GEN).toContain("corr.get('socketSkin')");
    const main = pyFunction(GEN, 'main');
    const lines = main.split('\n');
    const at = lines.findIndex((l) => l.includes('socket_skin(') && !/^\s*def /.test(l));
    expect(at).toBeGreaterThan(0);
    expect(lines[at - 1]!.trim()).toMatch(/^if corr and corr\.get\('socketSkin'\)/);
    // after the skin material is made and its surface applied: the slot is a copy of it
    const skin = lines.findIndex((l) => l.includes('apply_surface(body.data.materials[0]'));
    expect(skin).toBeGreaterThan(0);
    expect(skin).toBeLessThan(at);
    const mat = lines.findIndex((l) => l.includes('socket_material(') && !/^\s*def /.test(l));
    expect(mat).toBeGreaterThan(at);
    // the colour comes from the skin texture, not a fixed value
    const fn = pyFunction(GEN, 'socket_skin');
    expect(fn).toMatch(/materials\[0\]\.node_tree\.nodes/);
    expect(fn).toMatch(/np\.median/);
    expect(pyFunction(GEN, 'socket_material')).toMatch(/materials\[0\]\.copy\(\)/);
  });
});

/**
 * face-eye-oral@1.4.0 (round M): 1.3.0 coloured the socket lining but left it 2–4 mm off the 13 mm eye, so 65° side views
 * still showed a hollow inner corner. 1.4.0 pulls the nasal lining toward the eye, gated by the lid-lining gaze sweep;
 * 1.1.0, 1.2.0 and 1.3.0 must stay as released.
 */
describe('face-eye-oral@1.4.0: the nasal socket lining pulled toward the eye, older profiles kept', () => {
  const V13 = FACE_CORRECTIONS['face-eye-oral@1.3.0'];
  const V14 = FACE_CORRECTIONS['face-eye-oral@1.4.0' as keyof typeof FACE_CORRECTIONS];

  it('1.4.0 is a known profile; 1.1.0, 1.2.0, 1.3.0 and no profile keep their released request hashes', () => {
    expect(FACE_CORRECTION_PROFILES).toContain('face-eye-oral@1.4.0');
    expect(V14).toBeDefined();
    expect(appearanceIssues({ ...LOOK, corrections: 'face-eye-oral@1.4.0' as never })).toEqual([]);
    // pinned from fdbcf98 (1.1.0–1.3.0 as merged): adding 1.4.0 must not move their characters' requests
    expect(releasedHash({ ...LOOK, corrections: 'face-eye-oral@1.1.0' })).toBe('ecefa899653d9e49');
    expect(releasedHash({ ...LOOK, corrections: 'face-eye-oral@1.2.0' })).toBe('c6d2b773bb0e5318');
    expect(releasedHash({ ...LOOK, corrections: 'face-eye-oral@1.3.0' })).toBe('7cd56b04b4d202a6');
    expect(releasedHash(LOOK)).toBe('36b6e56ea894b332');
    for (const p of ['face-eye-oral@1.1.0', 'face-eye-oral@1.2.0', 'face-eye-oral@1.3.0'] as const) expect(FACE_CORRECTIONS[p].socketPull, p).toBeUndefined();
    expect(appearanceRequest({ ...LOOK, corrections: 'face-eye-oral@1.4.0' as never }, BODY).requestHash).not.toBe(
      appearanceRequest({ ...LOOK, corrections: 'face-eye-oral@1.3.0' }, BODY).requestHash,
    );
  });

  it('1.4.0 differs from 1.3.0 only in socketPull, bounded: at most 1 mm off the eye, clear of it beyond the lid lining', () => {
    const { profile: _a, socketPull, ...rest14 } = V14;
    const { profile: _b, ...rest13 } = V13;
    expect(rest14).toEqual(rest13);
    expect(socketPull).toBeDefined();
    const p = socketPull!;
    // the same lining selection as the socket colour
    expect(p.reachMm).toBe(V13.socketSkin!.reachMm);
    expect(p.facingCos).toBe(V13.socketSkin!.facingCos);
    // nasal sector: full weight inside the first angle, none beyond the second (never the upper/lower lid lining at 90°+)
    expect(p.nasalDeg[0]).toBeGreaterThan(0);
    expect(p.nasalDeg[0]).toBeLessThan(p.nasalDeg[1]);
    expect(p.nasalDeg[1]).toBeLessThanOrEqual(90);
    // the target is at most 1 mm off the eyeball and outside the outer shell (eyeball + outerShell gap) with clearance
    expect(p.targetMm).toBeLessThanOrEqual(1);
    expect(p.targetMm).toBeGreaterThan(V13.outerShell.gapMm + p.clearanceMm);
    // the gate keeps more clearance than the lid lining asks for, so the pull never undoes it
    expect(p.clearanceMm).toBeGreaterThan(V13.lidLining.clearanceMm);
    expect(p.maxPullMm).toBeGreaterThan(0);
    expect(p.maxPullMm).toBeLessThanOrEqual(4);
    expect(p.falloffMm).toBeGreaterThan(0);
    expect(p.backoff).toBeGreaterThan(0);
    expect(p.backoff).toBeLessThan(1);
    expect(Number.isInteger(p.rounds) && p.rounds >= 1).toBe(true);
  });

  it('appearance_gen.py pulls the socket only with a profile that asks for it, after the lid lining, over its sweep', () => {
    expect(GEN).toContain("corr.get('socketPull')");
    const main = pyFunction(GEN, 'main');
    const lines = main.split('\n');
    const at = lines.findIndex((l) => l.includes('socket_pull(') && !/^\s*def /.test(l));
    expect(at).toBeGreaterThan(0);
    expect(lines[at - 1]!.trim()).toMatch(/^if corr\.get\('socketPull'\) and 'eyes' in proxies:/);
    const lining = lines.findIndex((l) => l.includes('correct_lid_lining(') && !/^\s*def /.test(l));
    const measured = lines.findIndex((l) => l.includes('measure_lid_follow(') && !/^\s*def /.test(l));
    const colour = lines.findIndex((l) => l.includes('socket_skin(') && !/^\s*def /.test(l));
    expect(lining).toBeGreaterThan(0);
    expect(lining).toBeLessThan(at);
    expect(at).toBeLessThan(measured);
    // the colour slot selects the lining where the pull left it
    expect(at).toBeLessThan(colour);
    const fn = pyFunction(GEN, 'socket_pull');
    for (const k of Object.keys(V14.socketPull!)) expect(fn, k).toContain(`sp['${k}']`);
    // the gate poses the rig through the lid lining's sweep
    expect(fn).toContain("sweep_states(c['lidLining']['sweep'])");
    expect(fn).toMatch(/pose_eyes\(rig, yaw, pitch\)/);
  });
});
