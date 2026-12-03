import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { environments, props } from '../src/engines/render/library/catalog.js';
import { SFX } from '../src/engines/audio/sfx.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const mainSrc = fs.readFileSync(path.join(ROOT, 'src/engines/render/runtime/main.ts'), 'utf8');

describe('scene catalog ↔ runtime contract', () => {
  it('every catalog environment is registered in the runtime and vice versa', () => {
    const block = mainSrc.slice(mainSrc.indexOf('const ENVIRONMENTS'), mainSrc.indexOf('};', mainSrc.indexOf('const ENVIRONMENTS')));
    const registered = [...block.matchAll(/^\s*'?([a-z0-9-]+)'?:\s*build/gm)].map((m) => m[1]).sort();
    expect(registered).toEqual(Object.keys(environments).sort());
  });

  it('scopes are unique and every environment declares presets, anchors and a centre', () => {
    const scopes = Object.values(environments).map((e) => e.scope);
    expect(new Set(scopes).size).toBe(scopes.length);
    for (const e of Object.values(environments)) {
      expect(Object.keys(e.lightingPresets).length, e.id).toBeGreaterThanOrEqual(2);
      expect(e.anchors.center, e.id).toBeDefined();
      for (const a of Object.values(e.anchors)) expect(a.every(Number.isFinite), e.id).toBe(true);
    }
  });

  it('environment runtimes define exactly the catalog controls and presets', () => {
    const files: Record<string, string> = {
      'lab-interior': 'lab.ts',
      'station-exterior': 'exterior.ts',
      'biotech-lab': 'biotech.ts',
      'control-center': 'control.ts',
      'service-corridor': 'corridor.ts',
      observatory: 'observatory.ts',
      'research-platform': 'platform.ts',
      'array-exterior': 'array.ts',
    };
    for (const [id, file] of Object.entries(files)) {
      const src = fs.readFileSync(path.join(ROOT, 'src/engines/render/runtime/environments', file), 'utf8');
      const presetBlock = src.slice(src.indexOf('const PRESETS'), src.indexOf('};', src.indexOf('const PRESETS')));
      const presets = [...presetBlock.matchAll(/^\s*([a-zA-Z]+):\s*\{/gm)].map((m) => m[1]).sort();
      expect(presets, id).toEqual(Object.keys(environments[id].lightingPresets).sort());
      const firstPreset = presetBlock.match(/^\s*[a-zA-Z]+:\s*\{([^}]*)\}/m)![1];
      const controls = [...firstPreset.matchAll(/([a-zA-Z]+):/g)].map((m) => m[1]).sort();
      expect(controls, id).toEqual(Object.keys(environments[id].controls).sort());
    }
  });

  it('every catalog prop has a runtime builder', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/engines/render/runtime/props.ts'), 'utf8');
    const reg = src.slice(src.indexOf('const kitProps'));
    for (const id of Object.keys(props)) expect(new RegExp(`(^|\\s)'?${id}'?[:,]`, 'm').test(reg), id).toBe(true);
  });

  it('default ambiences exist and footsteps resolve to a sound', () => {
    for (const e of Object.values(environments)) {
      for (const a of e.defaultAmbience) expect(SFX[a], `${e.id}:${a}`).toBeDefined();
      expect(SFX[`footstep-${e.footstepSurface}`] ?? SFX['footstep-concrete']).toBeDefined();
    }
  });
});
