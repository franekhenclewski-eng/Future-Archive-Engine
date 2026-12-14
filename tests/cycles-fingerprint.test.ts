/**
 * Cycles cache correctness (src/engines/cycles/fingerprint.ts): every rendering-relevant input of a Cycles frame
 * changes its key, and nothing else does. Each test changes one dependency in an isolated copy and checks the key.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { glb } from './helpers.js';
import { PY_DIR, contractForReuse, cyclesAdapterFacts, cyclesAssetPinsHash, cyclesReuseKey, cyclesSourceHash } from '../src/engines/cycles/index.js';
import { frameKey } from '../src/engines/cycles/resume.js';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));

/** A copy of the real Blender adapter directory (sources and data, no bytecode). */
function adapterCopy(): string {
  const dir = tmp('fae-adapter-');
  for (const f of fs.readdirSync(PY_DIR)) if (/\.(py|json)$/.test(f)) fs.copyFileSync(path.join(PY_DIR, f), path.join(dir, f));
  return dir;
}

const append = (file: string, text: string) => fs.writeFileSync(file, fs.readFileSync(file, 'utf8') + text);

describe('cycles fingerprint: adapter sources', () => {
  it('changes when any statically imported adapter module or its data changes', () => {
    const dir = adapterCopy();
    const base = cyclesSourceHash(dir);
    expect(cyclesSourceHash(dir)).toBe(base); // deterministic
    // material, lighting/atmosphere, camera, character and grip conversion all live in these modules
    for (const f of ['materials.py', 'render_contract.py', 'grip.py', 'builder.py', 'costume.py', 'identities.json']) {
      const file = path.join(dir, f);
      const orig = fs.readFileSync(file);
      append(file, f.endsWith('.json') ? ' ' : '\n# changed\n');
      expect(cyclesSourceHash(dir), f).not.toBe(base);
      fs.writeFileSync(file, orig);
      expect(cyclesSourceHash(dir), f).toBe(base);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('does not change for parity-only modules (loaded by name, never in a production render)', () => {
    const dir = adapterCopy();
    const base = cyclesSourceHash(dir);
    append(path.join(dir, 'parity.py'), '\n# parity-only change\n');
    append(path.join(dir, 'pose_source.py'), '\n# parity-only change\n');
    expect(cyclesSourceHash(dir)).toBe(base);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('follows a module newly imported by the adapter', () => {
    const dir = adapterCopy();
    fs.writeFileSync(path.join(dir, 'newmod.py'), 'X = 1\n');
    const base = cyclesSourceHash(dir);
    append(path.join(dir, 'newmod.py'), 'Y = 2\n');
    expect(cyclesSourceHash(dir)).toBe(base); // not imported yet: not an input
    append(path.join(dir, 'materials.py'), '\nimport newmod\n');
    const imported = cyclesSourceHash(dir);
    append(path.join(dir, 'newmod.py'), 'Z = 3\n');
    expect(cyclesSourceHash(dir)).not.toBe(imported);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('cycles fingerprint: pinned external assets', () => {
  const script = (pins: string, comment = '') => `#!/usr/bin/env bash\n# ${comment}\nwhile read -r a b c; do :; done <<'PINS'\n${pins}\nPINS\n`;
  const A = 'base.obj 3dobjs/base.obj ' + 'a'.repeat(64);
  const B = 'default.mhskel rigs/default.mhskel ' + 'b'.repeat(64);

  it('changes with a pinned file, not with comments or pin order', () => {
    const dir = tmp('fae-pins-');
    const f = path.join(dir, 'fetch.sh');
    fs.writeFileSync(f, script(`${A}\n${B}`));
    const base = cyclesAssetPinsHash(f);
    fs.writeFileSync(f, script(`${B}\n${A}`, 'another comment'));
    expect(cyclesAssetPinsHash(f)).toBe(base);
    fs.writeFileSync(f, script(`${A}\n${B.replace('b'.repeat(64), 'c'.repeat(64))}`));
    expect(cyclesAssetPinsHash(f)).not.toBe(base);
    fs.writeFileSync(f, script(A));
    expect(cyclesAssetPinsHash(f)).not.toBe(base);
    fs.writeFileSync(f, '#!/usr/bin/env bash\n');
    expect(() => cyclesAssetPinsHash(f)).toThrow(/PINS/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('reads the real fetch script', () => {
    expect(cyclesAssetPinsHash()).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe('cycles fingerprint: production frame key', () => {
  it('a changed adapter module, asset pin or Blender version discards cached frames', () => {
    const dir = adapterCopy();
    const files = tmp('fae-key-');
    const contract = path.join(files, 'scene.json');
    const set = path.join(files, 'set.glb');
    fs.writeFileSync(contract, '{"contractVersion":"1.3.0"}');
    fs.writeFileSync(set, glb([Buffer.from('tex')], [0]));
    const key = (o: { blender?: string } = {}) => frameKey([contract, set], cyclesAdapterFacts(o.blender ?? '4.5.17', { dir }));
    const base = key();
    expect(key()).toBe(base);
    append(path.join(dir, 'render_contract.py'), '\n# adapter change\n');
    const changed = key();
    expect(changed).not.toBe(base);
    expect(key({ blender: '4.5.18' })).not.toBe(changed);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(files, { recursive: true, force: true });
  });
});

describe('cycles fingerprint: lookref --reuse-cycles key', () => {
  const contract = { contractVersion: '1.4.0', look: { refs: { grade: 'teal-amber@1.0.0' }, exposure: 1 }, samples: [{ lights: [{ type: 'spot', intensity: 10 }] }] };
  const facts = { source: 's1', assets: 'a1', blender: '4.5.17' };

  function withSet<T>(fn: (set: string) => T): T {
    const dir = tmp('fae-reuse-');
    const set = path.join(dir, 'set.glb');
    fs.writeFileSync(set, glb([Buffer.from('one'), Buffer.from('two')], [0, 1]));
    try {
      return fn(set);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  it('ignores component names and minor contract versions only', () => {
    expect(contractForReuse({ ...contract, contractVersion: '1.2.0', look: { refs: { grade: 'teal-amber@1.1.0' }, exposure: 1 } })).toBe(contractForReuse(contract));
    expect(contractForReuse({ ...contract, contractVersion: '2.0.0' })).not.toBe(contractForReuse(contract));
  });

  it('changes with the contract, the set content, the frame and every adapter fact', () =>
    withSet((set) => {
      const base = cyclesReuseKey(contract, set, 12, facts);
      expect(cyclesReuseKey(JSON.parse(JSON.stringify(contract)), set, 12, { ...facts })).toBe(base);
      const brighter = { ...contract, samples: [{ lights: [{ type: 'spot', intensity: 11 }] }] };
      expect(cyclesReuseKey(brighter, set, 12, facts)).not.toBe(base); // lighting conversion output
      expect(cyclesReuseKey(contract, set, 13, facts)).not.toBe(base);
      for (const k of Object.keys(facts)) expect(cyclesReuseKey(contract, set, 12, { ...facts, [k]: 'changed' }), k).not.toBe(base);
      // the same set exported with its textures in another order is the same set
      fs.writeFileSync(set, glb([Buffer.from('one'), Buffer.from('two')], [1, 0]));
      expect(cyclesReuseKey(contract, set, 12, facts)).toBe(base);
      // a changed material texture or geometry buffer is not
      fs.writeFileSync(set, glb([Buffer.from('one'), Buffer.from('two, edited')], [0, 1]));
      expect(cyclesReuseKey(contract, set, 12, facts)).not.toBe(base);
    }));

  it('an adapter change between two runs prevents reuse (regression: the key used to compare contracts only)', () =>
    withSet((set) => {
      const dir = adapterCopy();
      const before = cyclesReuseKey(contract, set, 12, cyclesAdapterFacts('4.5.17', { dir }));
      append(path.join(dir, 'materials.py'), '\n# material conversion changed\n');
      expect(cyclesReuseKey(contract, set, 12, cyclesAdapterFacts('4.5.17', { dir }))).not.toBe(before);
      fs.rmSync(dir, { recursive: true, force: true });
    }));
});
