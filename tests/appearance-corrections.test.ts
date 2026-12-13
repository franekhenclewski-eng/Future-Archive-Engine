/**
 * The opt-in face, eye and oral correction profile (FACE_CORRECTIONS, appearance_gen.py) and the two diagnostics fixes
 * that came with it (appearance_gen.py `axis_for`, head_export.py 1.3.0 eye drivers).
 * docs/character-system/HEAD_AND_FACE_GENERATION.md, "Face, eye and oral corrections".
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  FACE_CORRECTION_PROFILES,
  FACE_CORRECTIONS,
  appearanceFingerprint,
  appearanceIssues,
  appearanceLayers,
  appearanceRequest,
  type AppearanceSpec,
  type BodyRef,
} from '../src/engines/character/system/appearance.js';
import { lookApprovalKey } from '../src/engines/character/look-approval.js';
import { IRIS_RANGES } from '../src/engines/character-detail/iris.js';

const BODY: BodyRef = { id: 'bench-03', generatorVersion: '1.3.0', geometryHash: 'abc', request: { id: 'bench-03' }, factors: {} };
const LOOK: AppearanceSpec = { id: 'look', items: ['male_worksuit01', 'shoes02', 'short02'], skin: 'young_caucasian_male', eyes: 'brown', colours: { hair: '#3B2A20' } };
const WITH: AppearanceSpec = { ...LOOK, corrections: 'face-eye-oral@1.0.0' };
const ITEMS = { items: { male_worksuit01: { geometryHash: 'g1' }, shoes02: { geometryHash: 'g2' }, short02: { geometryHash: 'h1' } } } as never;
const CHARACTER = JSON.parse(fs.readFileSync('config/characters/testbed/testbed-operator-athletic.json', 'utf8')) as unknown;
const GEN = fs.readFileSync('src/engines/character/generation/blender/appearance_gen.py', 'utf8');
const HEAD_EXPORT = fs.readFileSync('src/engines/character-detail/blender/head_export.py', 'utf8');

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
    expect(req.requestHash).toBe('36b6e56ea894b332');
    expect(appearanceFingerprint(req, ITEMS)).toBe('89e584320d155b43');
    expect(appearanceLayers(req, ITEMS)).toEqual({ geometry: '0fec65bec8514cd6', look: '789bacbab70c4404' });
    expect(lookApprovalKey(CHARACTER, LOOK)).toBe('df57589f54d4ecf5');
    expect(req.surfaces.lashes?.tint).toBeUndefined();
  });

  it('a profile is carried in the request and moves the request hash, both fingerprint layers and the approval key', () => {
    const plain = appearanceRequest(LOOK, BODY);
    const req = appearanceRequest(WITH, BODY);
    expect(req.corrections).toEqual(FACE_CORRECTIONS['face-eye-oral@1.0.0']);
    // a copy: a caller editing the request cannot change the profile table
    expect(req.corrections).not.toBe(FACE_CORRECTIONS['face-eye-oral@1.0.0']);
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
      // adult eyeball radius 10.5–13.5 mm (the character-detail eyes check)
      expect(c.eyeballRadiusMm[0]).toBeGreaterThanOrEqual(10.5);
      expect(c.eyeballRadiusMm[1]).toBeLessThanOrEqual(13.5);
      expect(c.eyeballRadiusMm[0]).toBeLessThan(c.eyeballRadiusMm[1]);
      for (const lid of [c.lidFollow.upper, c.lidFollow.lower])
        for (const f of [lid.up, lid.down]) {
          expect(f).toBeGreaterThanOrEqual(0);
          expect(f).toBeLessThanOrEqual(1);
        }
      const brown = IRIS_RANGES.brown!;
      expect(c.brownEye.hueDeg).toBeGreaterThanOrEqual(brown.hue[0]);
      expect(c.brownEye.hueDeg).toBeLessThanOrEqual(brown.hue[1]);
      expect(c.brownEye.saturationScale).toBeGreaterThan(0);
      expect(c.brownEye.saturationScale).toBeLessThanOrEqual(1);
      for (const s of c.tongue.scale) expect(s).toBeLessThanOrEqual(1);
      expect(c.tongue.step).toBeLessThan(1);
    }
  });
});

describe('appearance_gen.py applies the profile (source contract)', () => {
  it('reads every parameter the request carries, under the names the request uses', () => {
    const p = FACE_CORRECTIONS['face-eye-oral@1.0.0'];
    // lashesFollowHair is applied in the request (the lash tint), not in Blender
    for (const k of Object.keys(p).filter((k) => k !== 'lashesFollowHair')) expect(GEN, k).toContain(`'${k}'`);
    for (const k of Object.keys(p.bite)) expect(GEN, `bite.${k}`).toContain(`['bite']['${k}']`);
    for (const k of Object.keys(p.tongue)) expect(GEN, `tongue.${k}`).toContain(`['tongue']['${k}']`);
    for (const k of Object.keys(p.brownEye)) expect(GEN, `brownEye.${k}`).toContain(`['brownEye']['${k}']`);
  });

  it('every correction runs only when the request names a profile', () => {
    const main = pyFunction(GEN, 'main');
    const lines = main.split('\n');
    for (const call of ['correct_eyes(', 'correct_bite(', 'correct_tongue(', 'brown_eye_image(', 'zero_hair_jaw(', 'lid_follow(', 'measure_lid_follow(']) {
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

describe('diagnostics fixes', () => {
  it('appearance_gen axis_for reads the reference tails from the evaluated rest pose', () => {
    // before: the tails were read from whatever the previous search had left posed, so lookDown could be scored
    // against eyes already turned up and report lookUp's axis
    const body = pyFunction(GEN, 'axis_for');
    const read = body.indexOf('t0 = ');
    expect(read).toBeGreaterThan(0);
    const before = body.slice(0, read);
    expect(before).toMatch(/ia\.pose\.reset\(rig\)\s*\n\s*bpy\.context\.view_layer\.update\(\)\s*\n\s*$/);
    // copies, not live references to the pose
    expect(body.slice(read).split('\n')[0]).toMatch(/\.tail\)\.copy\(\)/);
  });

  it('head_export 1.3.0 counts the bones constrained to an eye bone as eye-driven', () => {
    expect(/^HEAD_EXPORT_VERSION = '1\.3\.0'$/m.test(HEAD_EXPORT)).toBe(true);
    const fn = pyFunction(HEAD_EXPORT, 'eye_driven');
    expect(fn).toMatch(/c\.subtarget|'subtarget'/);
    expect(fn).toMatch(/not c\.mute/);
    expect(HEAD_EXPORT).toMatch(/drivers = \{'jawChain': jaw_chain, 'eyes': eye_driven\(rig\)\}/);
  });
});
