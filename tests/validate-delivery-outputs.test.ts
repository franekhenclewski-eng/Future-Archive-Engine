/**
 * The spec's delivery options (src/core/schema.ts `delivery`, src/engines/story/validate.ts deliveryIssues, ADR-042):
 * the embedded `fae_*` tags (`metadata: fae-tags@1.0.0`) and further outputs (`outputs`) are opt-in and refused for
 * the protected productions (ARCHIVE 001–003), as the colour pipeline is; `hevc@1.0.0` is refused everywhere until
 * owner decision P6-O1; the poster's time must be inside the film. ARCHIVE 001–003 as committed opt into nothing.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DELIVERY_METADATA, DELIVERY_OUTPUTS, parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { PROTECTED_PRODUCTIONS } from '../src/core/delivery.js';
import { deliveryIssues, validateSpec } from '../src/engines/story/validate.js';
import { twoShotSpec } from './film-fixtures.js';
import { clone, loadArchive001 } from './helpers.js';

const errorsOf = (spec: ProductionSpec) => validateSpec(spec).filter((i) => i.severity === 'error' && /delivery/.test(i.message));
const protectedCopy = (id: string, delivery: unknown): ProductionSpec => {
  const s = clone(loadArchive001());
  s.id = id;
  return parseProductionSpec({ ...s, delivery });
};

describe('delivery options in the schema', () => {
  it('names the opt-ins it accepts, and nothing else', () => {
    expect(DELIVERY_METADATA).toEqual(['fae-tags@1.0.0']);
    expect(DELIVERY_OUTPUTS).toEqual(['master-prores@1.0.0', 'hevc@1.0.0']);
    const ok = twoShotSpec({}, { delivery: { metadata: 'fae-tags@1.0.0', outputs: ['master-prores@1.0.0'], poster: { at: 0.4 } } });
    expect(ok.delivery).toEqual({ metadata: 'fae-tags@1.0.0', outputs: ['master-prores@1.0.0'], poster: { at: 0.4 } });
    for (const delivery of [{ metadata: 'fae-tags@2.0.0' }, { outputs: ['webm@1.0.0'] }, { poster: { at: -1 } }, { poster: { at: 1, frame: 3 } }, { colour: 'legacy' }])
      expect(() => twoShotSpec({}, { delivery }), JSON.stringify(delivery)).toThrow();
  });
});

describe('delivery options in the validator', () => {
  it('accepts the opt-ins for a new production', () => {
    expect(errorsOf(twoShotSpec({}, { delivery: { color: 'bt709@1.0.0', metadata: 'fae-tags@1.0.0', outputs: ['master-prores@1.0.0'], poster: { at: 1.5 } } }))).toEqual([]);
  });

  it('refuses the tags and further outputs for every protected production, as the colour pipeline', () => {
    expect(PROTECTED_PRODUCTIONS).toHaveLength(3);
    for (const id of PROTECTED_PRODUCTIONS) {
      const tags = errorsOf(protectedCopy(id, { metadata: 'fae-tags@1.0.0' })).map((i) => i.message);
      expect(tags).toEqual([`delivery.metadata "fae-tags@1.0.0": embedded tags change the film's bytes; ${id} is a protected production (its facts stay in the manifest)`]);
      const master = errorsOf(protectedCopy(id, { outputs: ['master-prores@1.0.0'] })).map((i) => i.message);
      expect(master).toEqual([`delivery.outputs master-prores@1.0.0: further outputs of ${id} are a decision reserved for the owner (protected production)`]);
      // the poster's time is not refused: it changes no film byte
      expect(errorsOf(protectedCopy(id, { poster: { at: 1 } }))).toEqual([]);
    }
  });

  it('refuses hevc@1.0.0 everywhere, pending owner decision P6-O1, and an output named twice', () => {
    const hevc = errorsOf(twoShotSpec({}, { delivery: { outputs: ['hevc@1.0.0'] } })).map((i) => i.message);
    expect(hevc).toEqual(['delivery.outputs "hevc@1.0.0" is refused, pending owner decision P6-O1']);
    const twice = errorsOf(twoShotSpec({}, { delivery: { outputs: ['master-prores@1.0.0', 'master-prores@1.0.0'] } })).map((i) => i.message);
    expect(twice).toEqual(['delivery.outputs names master-prores@1.0.0 more than once']);
  });

  it('refuses a poster time that is not inside the film', () => {
    const spec = twoShotSpec({}, { delivery: { poster: { at: 2 } } }); // two one-second shots: the film is 2 s long
    expect(errorsOf(spec).map((i) => i.message)).toEqual(['delivery.poster.at 2 s is not inside the film (2.00 s long)']);
    expect(deliveryIssues({ id: 'x', delivery: { poster: { at: 1.99 } } }, 2)).toEqual([]);
    expect(deliveryIssues({ id: 'x', delivery: undefined }, 2)).toEqual([]);
  });

  it('ARCHIVE 001–003 as committed opt into none of it', () => {
    for (const id of PROTECTED_PRODUCTIONS) {
      const raw = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'projects', id, 'project.json'), 'utf8'));
      expect(raw.delivery?.metadata, id).toBeUndefined();
      expect(raw.delivery?.outputs, id).toBeUndefined();
      expect(errorsOf(parseProductionSpec(raw)), id).toEqual([]);
    }
  });
});
