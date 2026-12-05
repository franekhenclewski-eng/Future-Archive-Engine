import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseProductionSpec } from '../src/core/schema.js';
import {
  allComponents,
  composeCamera,
  componentHash,
  deltaE,
  findComponent,
  gradeImage,
  grainHash,
  kelvinToRgb,
  LEGACY_GRADE,
  lighting,
  lookIssues,
  lookPost,
  looks,
  luminance,
  refOf,
  resolveLook,
  resolveRig,
  REGISTRIES,
  UNREAL_BLOOM_GAIN,
} from '../src/core/look/index.js';
import { snapshot } from '../src/core/look/snapshot.js';
import { projectPoint } from '../src/core/framing.js';
import { buildPayload } from '../src/engines/render/host/index.js';
import { QUALITY } from '../src/engines/render/index.js';
import { validateSpec } from '../src/engines/story/index.js';
import { clone, loadArchive001 } from './helpers.js';

const ARCHIVES = ['archive-001-the-last-signal', 'archive-002-the-unsent-reply', 'archive-003-the-third-signature'];
const archive = (id: string) => parseProductionSpec(JSON.parse(fs.readFileSync(path.join('projects', id, 'project.json'), 'utf8')));

describe('look library manifests', () => {
  it('every component has a valid reference and its dependencies exist', () => {
    const all = allComponents();
    expect(all.length).toBeGreaterThan(50);
    for (const c of all) {
      expect(refOf(c)).toMatch(/^[a-z0-9-]+@\d+\.\d+\.\d+$/);
      for (const d of c.dependencies) expect(findComponent(d), `${refOf(c)} → ${d}`).toBeDefined();
    }
  });

  it('published components are immutable (snapshot)', () => {
    const saved = JSON.parse(fs.readFileSync('src/core/look/snapshots.json', 'utf8')) as Record<string, string>;
    const now = snapshot();
    // every published version still exists with the same content; new versions must be added to the snapshot
    for (const [k, v] of Object.entries(saved)) expect(now[k], k).toBe(v);
    expect(Object.keys(now).sort()).toEqual(Object.keys(saved).sort());
  });

  it('the archive-legacy grade is exactly the style.ts grade and stable', () => {
    const g = REGISTRIES.grade.require('archive-legacy@1.0.0');
    expect(g.status).toBe('stable');
    expect({ ...g.params, distortion: 0 }).toEqual(LEGACY_GRADE);
    expect(componentHash(g)).toMatch(/^[0-9a-f]{16}$/);
  });

  it('covers the required presets', () => {
    const ids = (k: keyof typeof REGISTRIES) => REGISTRIES[k].all().map((c) => c.id);
    expect(ids('lighting')).toEqual(
      expect.arrayContaining(['laboratory', 'industrial', 'emergency', 'cold-scifi', 'warm-interior', 'high-contrast', 'low-key', 'exterior', 'backlight-rim', 'practicals']),
    );
    expect(ids('material')).toEqual(
      expect.arrayContaining([
        'metal-brushed',
        'metal-polished',
        'metal-anodized',
        'metal-painted',
        'metal-scratched',
        'metal-worn',
        'glass-clear',
        'glass-tinted',
        'glass-visor',
        'glass-reflective',
        'glass-frosted',
        'glass-layered',
        'fabric-suit',
        'rubber-matte',
        'carbon-fibre',
        'concrete',
        'floor-epoxy',
        'organic-specimen',
      ]),
    );
  });
});

describe('colour', () => {
  it('kelvinToRgb follows the Planckian locus', () => {
    const warm = kelvinToRgb(2700);
    expect(warm[0]).toBe(1);
    expect(warm[1]).toBeGreaterThan(warm[2]);
    const cold = kelvinToRgb(12000);
    expect(cold[2]).toBe(1);
    const d65 = kelvinToRgb(6500);
    expect(Math.min(...d65)).toBeGreaterThan(0.9); // near white
    expect(deltaE([1, 1, 1], [1, 1, 1])).toBe(0);
    expect(deltaE([0.18, 0.18, 0.18], [0.2, 0.18, 0.18])).toBeGreaterThan(1);
  });
});

describe('lighting rigs', () => {
  it('places lights relative to the camera axis and delivers the target illuminance', () => {
    const rig = lighting.require('high-contrast@1.0.0');
    const [key] = resolveRig(rig, [0, 0, 0], [0, 1.5, 5]);
    // azimuth +75: screen right of a camera at +Z looking at -Z is +X
    expect(key.position[0]).toBeGreaterThan(2);
    const d = Math.hypot(key.position[0] - key.target[0], key.position[1] - key.target[1], key.position[2] - key.target[2]);
    expect(d).toBeCloseTo(3.5, 5);
    expect(key.intensity / (d * d)).toBeCloseTo(10, 5);
    expect(key.castShadow).toBe(true);
  });

  it('rect lights never cast shadows (Three.js RectAreaLight has none)', () => {
    for (const rig of lighting.all()) for (const l of resolveRig(rig, [0, 0, 0], [0, 1.5, 4])) if (l.type === 'rect') expect(l.castShadow).toBe(false);
  });
});

describe('look resolution and validation', () => {
  it('a shot preset replaces the production parts; explicit fields win', () => {
    const r = resolveLook({ preset: 'lab-clean@1.0.0' }, { preset: 'noir-contrast@1.0.0', grade: 'cinematic-neutral@1.0.0' })!;
    expect(r.refs.lighting).toBe('high-contrast@1.0.0');
    expect(r.refs.grade).toBe('cinematic-neutral@1.0.0');
    expect(resolveLook(undefined, undefined)).toBeUndefined();
    expect(() => resolveLook({ grade: 'nope@1.0.0' })).toThrow(/unknown grade/);
    expect(resolveLook(undefined, { preset: 'measurement@1.0.0' })!.lighting).toBeUndefined();
  });

  it('every look preset resolves', () => {
    for (const l of looks.all()) expect(resolveLook({ preset: refOf(l) })!.grade).toBeDefined();
  });

  it('refuses experimental components in ARCHIVE productions and unknown references anywhere', () => {
    expect(lookIssues('archive-004-x', { preset: 'lab-clean@1.0.0' }).errors.join()).toMatch(/not allowed in ARCHIVE/);
    expect(lookIssues('archive-004-x', { grade: 'archive-legacy@1.0.0' }).errors).toEqual([]);
    expect(lookIssues('testbed-x', { preset: 'lab-clean@1.0.0' }).warnings.join()).toMatch(/experimental/);
    expect(lookIssues('testbed-x', undefined, [{ id: 'S01', look: { lighting: 'laboratory@9.0.0' } }]).errors.join()).toMatch(/versions: laboratory@1.0.0/);
    const spec = clone(loadArchive001()) as ReturnType<typeof loadArchive001>;
    spec.look = { preset: 'lab-clean@1.0.0' };
    expect(validateSpec(spec).some((i) => i.severity === 'error' && /not allowed in ARCHIVE/.test(i.message))).toBe(true);
  });

  it('ARCHIVE 001–003 use no look: payloads are unchanged', () => {
    for (const id of ARCHIVES) {
      const spec = archive(id);
      expect(spec.look).toBeUndefined();
      for (const s of spec.shots) {
        expect(s.look).toBeUndefined();
        expect('look' in buildPayload(spec, s, QUALITY.preview)).toBe(false);
      }
    }
  });
});

describe('composition presets', () => {
  it('frame a standing figure inside the vertical frame at every size', () => {
    for (const preset of ['wide', 'medium', 'moving'] as const) {
      const c = composeCamera(preset, { subject: [1, 0, -2], height: 1.75, heading: 0.4, azimuth: 20 });
      const head = projectPoint(c.position, c.target, c.lens, [1, 1.7, -2]);
      expect(head.inFront).toBe(true);
      expect(Math.abs(head.y)).toBeLessThan(1);
    }
    const cu = composeCamera('close-up', { subject: [0, 0, 0], height: 1.75 });
    const chin = projectPoint(cu.position, cu.target, cu.lens, [0, 1.5, 0]);
    expect(Math.abs(chin.y)).toBeLessThan(1);
    const feet = projectPoint(cu.position, cu.target, cu.lens, [0, 0, 0]);
    expect(Math.abs(feet.y)).toBeGreaterThan(1); // a close-up does not show the feet
  });
});

describe('shared post stage (gradeImage)', () => {
  const flat = (w: number, h: number, v: number) => new Uint8Array(w * h * 3).fill(v);

  it('is the identity for a neutral grade', () => {
    const img = new Uint8Array(16 * 16 * 3).map((_, i) => (i * 37) % 256);
    const p = lookPost({ grade: REGISTRIES.grade.require('neutral-reference@1.0.0') })!.params;
    expect(Buffer.from(gradeImage(img, 16, 16, 0, p))).toEqual(Buffer.from(img));
  });

  it('applies the archive grade math of the shader (centre pixel, no grain)', () => {
    const p = { ...LEGACY_GRADE, grain: 0 };
    const out = gradeImage(flat(9, 9, 128), 9, 9, 0, p);
    // hand evaluation of ArchiveGradeShader at the centre: luma 0.502, split tone, saturation, contrast, vignette 1
    const v = 128 / 255;
    const s = ((x: number) => x * x * (3 - 2 * x))((v - 0.15) / 0.6);
    const ch = (k: number) => {
      const tinted = v * (p.shadowTint[k] + (p.highlightTint[k] - p.shadowTint[k]) * s);
      const luma = 0.2126 * v + 0.7152 * v + 0.0722 * v;
      return Math.round(((luma + (tinted - luma) * p.saturation - 0.5) * p.contrast + 0.5) * 255);
    };
    const c = (4 * 9 + 4) * 3;
    expect([out[c], out[c + 1], out[c + 2]]).toEqual([ch(0), ch(1), ch(2)]);
    // vignette darkens the corner
    expect(out[0]).toBeLessThan(out[c]);
  });

  it('grain is zero-mean, bounded and deterministic per frame', () => {
    const p = { ...REGISTRIES.grade.require('neutral-reference@1.0.0').params, grain: 0.05, distortion: 0 };
    const a = gradeImage(flat(64, 64, 115), 64, 64, 3, p);
    const b = gradeImage(flat(64, 64, 115), 64, 64, 3, p);
    expect(Buffer.from(a)).toEqual(Buffer.from(b));
    const mean = a.reduce((s, x) => s + x, 0) / a.length;
    expect(Math.abs(mean - 115)).toBeLessThan(0.6);
    expect(Math.max(...a) - Math.min(...a)).toBeLessThanOrEqual(Math.ceil(0.05 * 1.4 * 255) + 1);
    for (let i = 0; i < 100; i++) {
      const h = grainHash(i * 3.7, i * 1.3 + 9);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThan(1);
    }
    expect(luminance([1, 1, 1])).toBeCloseTo(1, 6);
  });
});

describe('bloom calibration (grade and look 1.1.0)', () => {
  it('1.1.0 grades are their 1.0.0 with the excess bloom model only; 1.0.0 and the ARCHIVE grade keep UnrealBloom', () => {
    const v11 = REGISTRIES.grade.all().filter((g) => g.version === '1.1.0');
    expect(v11.map((g) => g.id).sort()).toEqual(['bleach-bypass', 'cinematic-neutral', 'cold-scifi', 'teal-amber', 'warm-interior']);
    for (const g of v11) {
      const old = REGISTRIES.grade.require(`${g.id}@1.0.0`);
      expect(g.bloom).toEqual({ ...old.bloom, model: 'excess' });
      expect({ ...g, version: '', description: '', bloom: null }).toEqual({ ...old, version: '', description: '', bloom: null });
    }
    for (const g of REGISTRIES.grade.all().filter((x) => x.version === '1.0.0')) expect(g.bloom.model).toBeUndefined();
  });

  it('1.1.0 look presets differ from 1.0.0 only by the calibrated grade', () => {
    const v11 = REGISTRIES.look.all().filter((l) => l.version === '1.1.0');
    expect(v11.length).toBe(10);
    for (const l of v11) {
      const old = REGISTRIES.look.require(`${l.id}@1.0.0`);
      expect(l.grade).toBe(old.grade.replace('@1.0.0', '@1.1.0'));
      expect({ ...l, version: '', description: '', grade: '', dependencies: [] }).toEqual({ ...old, version: '', description: '', grade: '', dependencies: [] });
      expect(resolveLook({ preset: refOf(l) })!.grade!.bloom.model).toBe('excess');
    }
  });

  it('UNREAL_BLOOM_GAIN matches the installed UnrealBloomPass composite (3.0 × Σ lerpBloomFactor = 9)', () => {
    const src = fs.readFileSync('node_modules/three/examples/jsm/postprocessing/UnrealBloomPass.js', 'utf8');
    expect(src).toMatch(/vec3 bloom = 3\.0 \* bloomStrength \*/);
    expect(src).toMatch(/const bloomFactors = \[ 1\.0, 0\.8, 0\.6, 0\.4, 0\.2 \]/);
    expect(src).toMatch(/float mirrorFactor = 1\.2 - factor;\s*return mix\( factor, mirrorFactor, bloomRadius \);/);
    const factors = [1.0, 0.8, 0.6, 0.4, 0.2];
    for (const r of [0, 0.4, 1]) expect(3 * factors.reduce((a, f) => a + f + (1.2 - f - f) * r, 0)).toBeCloseTo(UNREAL_BLOOM_GAIN, 9);
  });
});
