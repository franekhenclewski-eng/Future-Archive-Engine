/**
 * Which locomotion a payload and a shot key carry (design §2.1, D10): the plan of every character, in every production.
 * tests/contact-metrics.test.ts tests the measurement of the feet.
 *
 * `animation.contact` chose the foot contact model of the drawing before locomotion 2.0.0, and a spec that still has it is
 * refused with what to do: a setting that nothing reads must not look as if it worked.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { buildPayload } from '../src/engines/render/host/index.js';
import { QUALITY } from '../src/engines/render/index.js';
import { LOCOMOTION_VERSION, planShot } from '../src/engines/character/index.js';
import { visualShotKey } from '../src/pipeline/cache.js';
import { clone, loadArchive001 } from './helpers.js';

const ROOT = path.resolve(import.meta.dirname, '..');

describe('locomotion in the payload', () => {
  it('every character of every committed production has a plan of the one locomotion there is', () => {
    let planned = 0;
    for (const dir of ['projects', 'testbeds'])
      for (const id of fs.readdirSync(path.join(ROOT, dir))) {
        const file = path.join(ROOT, dir, id, 'project.json');
        if (!fs.existsSync(file)) continue;
        const spec = parseProductionSpec(JSON.parse(fs.readFileSync(file, 'utf8')));
        spec.shots.forEach((shot, i) => {
          const { version, plans, unresolved } = planShot(spec, i);
          expect([version, unresolved], `${id} ${shot.id}`).toEqual([LOCOMOTION_VERSION, []]);
          expect(Object.keys(plans).sort(), `${id} ${shot.id}`).toEqual(shot.characters.map((c) => c.cast).sort());
          for (const p of Object.values(plans)) expect(p.version).toBe(LOCOMOTION_VERSION);
          planned += shot.characters.length;
        });
      }
    expect(planned).toBeGreaterThan(50);
  });

  it('a payload carries those plans', () => {
    const spec = loadArchive001();
    const i = spec.shots.findIndex((s) => s.characters.length > 0);
    expect(buildPayload(spec, spec.shots[i], QUALITY.preview).locomotion).toEqual({ version: LOCOMOTION_VERSION, plans: planShot(spec, i).plans });
  });

  it('a spec with the removed `animation` block is refused, whatever is in it, and the message says what to do', () => {
    const spec = loadArchive001();
    expect('animation' in spec).toBe(false);
    for (const animation of [{ contact: 1 }, { contact: 2 }, { contact: 3 }, {}, null])
      expect(() => parseProductionSpec({ ...clone(spec), animation }), JSON.stringify(animation)).toThrow(/animation\.contact was removed.*delete the \\?"animation\\?" block/);
  });

  it('nothing chooses another locomotion by environment or configuration', () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const f = path.join(dir, e.name);
        if (e.isDirectory()) walk(f);
        else if (/\.(ts|mts|py|json)$/.test(e.name) && /FAE_[A-Z_]*LOCO|"locomotion"/.test(fs.readFileSync(f, 'utf8'))) offenders.push(path.relative(ROOT, f));
      }
    };
    walk(path.join(ROOT, 'src'));
    walk(path.join(ROOT, 'config'));
    expect(offenders).toEqual([]);
  });
});

describe('locomotion in the shot key (design D10)', () => {
  const spec = loadArchive001();
  const i = spec.shots.findIndex((s) => s.characters.some((c) => c.actions.some((a) => a.clip === 'walk')));
  const key = (x: ProductionSpec) => visualShotKey(x, x.shots[i].id, 'r', 'preview');

  it('is the plan of the shot, not the name of the production', () => {
    expect(key(parseProductionSpec({ ...clone(spec), id: 'archive-copy' }))).toBe(key(spec));
  });

  // the bundle hash of the runtime does not know the planner, which runs on this side
  it('changes when the planner gives the same shot another plan', async () => {
    const { cast } = spec.shots[i].characters[0];
    vi.resetModules();
    vi.doMock('../src/engines/character/index.js', async (original) => {
      const real = await original<typeof import('../src/engines/character/index.js')>();
      const planShot: typeof real.planShot = (x, index) => {
        const p = real.planShot(x, index);
        return { ...p, plans: { ...p.plans, [cast]: { ...p.plans[cast], horizon: p.plans[cast].horizon + 0.001 } } };
      };
      return { ...real, planShot };
    });
    try {
      const other = await import('../src/pipeline/cache.js');
      expect(other.visualShotKey(spec, spec.shots[i].id, 'r', 'preview')).not.toBe(key(spec));
    } finally {
      vi.doUnmock('../src/engines/character/index.js');
      vi.resetModules();
    }
  });
});
