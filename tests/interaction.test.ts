/** Tablet grip contract (character/interaction.ts): selectable, legacy per renderer, carried to Cycles only when set. */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseProductionSpec } from '../src/core/schema.js';
import { LEGACY_TABLET_GRIP, TABLET_GRIPS, tabletGrip } from '../src/engines/character/interaction.js';
import { resolveCharacters } from '../src/engines/cycles/contract.js';
import { scriptHash } from '../src/pipeline/production.js';
import { validateSpec } from '../src/engines/story/index.js';
import { IDENTITY_SOURCES } from '../src/engines/cycles/identity-assets.js';
import { cyclesSourceFiles } from '../src/engines/cycles/render-shot.js';

const ARCHIVES = ['archive-001-the-last-signal', 'archive-002-the-unsent-reply', 'archive-003-the-third-signature'];
const PART1_SCRIPT_HASH: Record<string, string> = {
  'archive-001-the-last-signal': 'b346f3dc2b2b1248',
  'archive-002-the-unsent-reply': '3c6af7cb5682a289',
  'archive-003-the-third-signature': 'f5ffc37d81aaa7bd',
};
const load = (p: string) => parseProductionSpec(JSON.parse(fs.readFileSync(p, 'utf8')));

describe('tablet grip contract', () => {
  it('defines both grips with the same holding hand, and keeps each renderer legacy grip without a spec choice', () => {
    expect(Object.keys(TABLET_GRIPS).sort()).toEqual(['carry', 'read']);
    for (const g of Object.values(TABLET_GRIPS)) {
      expect(g.hand).toBe('L');
      expect(g.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(g.contacts.length).toBeGreaterThan(0);
    }
    expect(LEGACY_TABLET_GRIP).toEqual({ threejs: 'read', cycles: 'carry' });
    expect(tabletGrip('threejs', undefined)).toBe('read');
    expect(tabletGrip('cycles', undefined)).toBe('carry');
    expect(tabletGrip('threejs', 'carry')).toBe('carry');
    expect(tabletGrip('cycles', 'read')).toBe('read');
  });

  it('ARCHIVE 001–003 name no grip: their interpretation and script hashes are unchanged', () => {
    for (const id of ARCHIVES) {
      const spec = load(`projects/${id}/project.json`);
      for (const s of spec.shots) for (const c of s.characters) expect(c.grip).toBeUndefined();
      // the script hash at the end of Part 1 (commit 329ae34): the new optional fields changed no parse
      expect(scriptHash(spec)).toBe(PART1_SCRIPT_HASH[id]);
    }
  });

  it('the reference testbed selects both grips; the Cycles contract carries the grip only when the spec sets it', () => {
    const spec = load('testbeds/testbed-tablet-grip/project.json');
    const grips = spec.shots.map((s) => s.characters[0].grip);
    expect(grips).toEqual([undefined, 'read', 'carry', 'carry']);
    const legacy = resolveCharacters(spec, spec.shots[0], 2)[0];
    expect('grip' in legacy).toBe(false);
    expect(resolveCharacters(spec, spec.shots[1], 2)[0].grip).toBe('read');
    expect(resolveCharacters(spec, spec.shots[2], 2)[0].grip).toBe('carry');
  });

  it('the validator refuses a grip without a tablet or clipboard', () => {
    const raw = JSON.parse(fs.readFileSync('testbeds/testbed-tablet-grip/project.json', 'utf8'));
    raw.shots[1].characters[0].holding = 'none';
    const issues = validateSpec(parseProductionSpec(raw));
    expect(issues.some((i) => i.severity === 'error' && /grip "read" but holds nothing/.test(i.message))).toBe(true);
    expect(validateSpec(load('testbeds/testbed-tablet-grip/project.json')).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('the Cycles reading grip is production code but not an identity source (no identity model rebuild)', () => {
    expect(cyclesSourceFiles()).toContain('grip.py');
    expect(IDENTITY_SOURCES).not.toContain('grip.py');
    for (const f of IDENTITY_SOURCES) if (f.endsWith('.py')) expect(fs.readFileSync(`src/engines/cycles/blender/${f}`, 'utf8')).not.toMatch(/def read_tablet/);
  });

  // regression: read_tablet addressed metacarpal5 (the MakeHuman rig has metacarpal1–4) and failed in Blender
  const SKEL = path.join(process.env.FAE_MAKEHUMAN_DIR ?? 'assets/cache/makehuman', 'default.mhskel');
  it.skipIf(!fs.existsSync(SKEL))('every bone the Cycles reading grip addresses exists in the MakeHuman rig', () => {
    const bones = new Set(Object.keys((JSON.parse(fs.readFileSync(SKEL, 'utf8')) as { bones: Record<string, unknown> }).bones));
    const src = fs.readFileSync('src/engines/cycles/blender/grip.py', 'utf8');
    const lines = src.split('\n');
    const flexKeys = [...(src.match(/READ_FLEX = \{([^}]*)\}/)?.[1] ?? '').matchAll(/(\d+):/g)].map((m) => +m[1]);
    // loop variables come from this line or the loops just above it
    const loopRanges = (k: number) => {
      const line = lines.slice(Math.max(0, k - 3), k + 1).join(' ');
      const ranges: Record<string, number[]> = {};
      for (const m of line.matchAll(/for (\w), \w+ in READ_FLEX\.items\(\)/g)) ranges[m[1]] = flexKeys;
      for (const m of line.matchAll(/for (\w), \w+ in zip\(\(([\d, ]+)\)/g)) ranges[m[1]] = m[2].split(',').map(Number);
      for (const m of line.matchAll(/for (\w) in range\((\d+), (\d+)\)/g)) ranges[m[1]] = Array.from({ length: +m[3] - +m[2] }, (_, k) => +m[2] + k);
      for (const m of line.matchAll(/for (\w) in \(([\d, ]+)\)/g)) ranges[m[1]] = m[2].split(',').map(Number);
      return ranges;
    };
    // a helper's parameters take the values its call sites pass from their loops (e.g. _lift_finger(rig, s, i, ...))
    const params: Record<string, string[]> = {};
    for (const m of src.matchAll(/^def (\w+)\(([^)]*)\)/gm)) params[m[1]] = m[2].split(',').map((a) => a.trim().split('=')[0]);
    const paramRanges: Record<string, Record<string, number[]>> = {};
    for (const [k, l] of lines.entries()) {
      if (/^\s*def /.test(l)) continue;
      for (const m of l.matchAll(/\b(\w+)\(([^()]*)\)/g)) {
        if (!params[m[1]]) continue;
        const ranges = loopRanges(k);
        m[2].split(',').forEach((arg, p) => {
          const r = ranges[arg.trim()];
          const name = params[m[1]][p];
          if (r && name) (paramRanges[m[1]] ??= {})[name] = [...new Set([...(paramRanges[m[1]]?.[name] ?? []), ...r])];
        });
      }
    }
    const names: string[] = [];
    let fn = '';
    for (const [k, l] of lines.entries()) {
      fn = l.match(/^def (\w+)/)?.[1] ?? (/^\S/.test(l) ? '' : fn);
      const ranges = { ...(paramRanges[fn] ?? {}), ...loopRanges(k) };
      for (const m of l.matchAll(/f'([a-z]+[a-z0-9{}-]*)\.\{s\}'/g)) {
        let expanded = [m[1]];
        for (const v of Object.keys(ranges)) if (m[1].includes(`{${v}}`)) expanded = expanded.flatMap((t) => ranges[v].map((x) => t.replaceAll(`{${v}}`, String(x))));
        names.push(...expanded);
      }
    }
    expect(names.length).toBeGreaterThan(10);
    for (const n of names) {
      expect(n, n).not.toMatch(/[{}]/);
      for (const side of ['L', 'R']) expect(bones.has(`${n}.${side}`), `${n}.${side}`).toBe(true);
    }
  });
});
