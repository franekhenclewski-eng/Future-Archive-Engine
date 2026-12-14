import fs from 'node:fs';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { FOG_MATCH_DISTANCE, atmospheres, resolveLook } from '../src/core/look/index.js';
import { MAX_LIGHTS, inscatterOptions, pickLights } from '../src/engines/render/runtime/inscatter.js';

describe('Three.js in-scattering pass (runtime/inscatter.ts)', () => {
  it('uses the Cycles fog match distance (render_contract.py FOG_MATCH_DISTANCE)', () => {
    const py = fs.readFileSync('src/engines/cycles/blender/render_contract.py', 'utf8');
    expect(Number(/^FOG_MATCH_DISTANCE = ([\d.]+)/m.exec(py)?.[1])).toBe(FOG_MATCH_DISTANCE);
  });

  it('is off unless the experiment or the profile asks, and needs a look atmosphere', () => {
    expect(inscatterOptions(undefined, 1)).toEqual({});
    expect(inscatterOptions(resolveLook({ preset: 'rim-silhouette@1.1.0' }))).toEqual({});
    expect(inscatterOptions(resolveLook({ preset: 'rim-silhouette@1.1.0' }), 0)).toEqual({});
    const steam = atmospheres.require('steam@1.0.0');
    expect(inscatterOptions(resolveLook({ preset: 'rim-silhouette@1.1.0' }), 1)).toEqual({
      inscatter: { anisotropy: steam.volume.anisotropy, densityScale: steam.volume.densityScale, strength: 1 },
    });
  });

  it('no 1.0.0 atmosphere profile turns it on', () => {
    for (const a of atmospheres.all()) expect(a.inscatter, `${a.id}@${a.version}`).toBeUndefined();
  });

  it('picks visible punctual lights, strongest first, at most MAX_LIGHTS', () => {
    const lights: THREE.Light[] = [new THREE.HemisphereLight('#fff', '#000', 5), new THREE.AmbientLight('#fff', 9), new THREE.SpotLight('#fff', 0)];
    for (let i = 0; i < MAX_LIGHTS + 3; i++) lights.push(new THREE.PointLight('#fff', i + 1));
    lights.push(new THREE.DirectionalLight('#fff', 100));
    const picked = pickLights(lights);
    expect(picked).toHaveLength(MAX_LIGHTS);
    expect(picked[0]).toBeInstanceOf(THREE.DirectionalLight);
    expect(picked.every((l) => l.type !== 'HemisphereLight' && l.intensity > 0)).toBe(true);
    expect(picked.map((l) => l.intensity)).toEqual([...picked.map((l) => l.intensity)].sort((a, b) => b - a));
  });
});
