/**
 * Character production contract and unified preparation (brief §3.1–3.3; docs/production/CHARACTER_PIPELINE.md,
 * ADR-045). Pure: specs are read, nothing is rendered or generated. Generated bodies are fixtures written into a
 * temporary FAE_OUTPUT_DIR (a report and a body.blend placeholder), so `ensureGeneratedBodies` finds them ready and
 * never starts Blender; identity models stay off (env {}), so `prepareIdentityModels` builds nothing.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { DOMAIN_AUDIT } from '../src/core/generation/domains.js';
import { Logger } from '../src/core/logger.js';
import {
  CHARACTER_PRODUCTION_SCHEMA,
  LIMITATIONS,
  TABLET_GRIPS,
  characterSystem as cs,
  characters,
  generatedBodyRef,
  lookApprovalKey,
  readAppearanceFile,
  type CharacterProductionContract,
  type LookApprovals,
} from '../src/engines/character/index.js';
import { APPEARANCE_CATALOG, SOCKETS as APPEARANCE_SOCKETS } from '../src/engines/character/system/appearance.js';
import { manifest as deformationManifest } from '../src/engines/deformation/manifest.js';
import { manifest as motionManifest } from '../src/engines/motion/manifest.js';
import { manifest as physicsManifest } from '../src/engines/physics/manifest.js';
import { manifest as detailManifest } from '../src/engines/character-detail/manifest.js';
import { PRODUCTION_STAGES_USE_DEFORMATION } from '../src/engines/deformation/modes.js';
import { PRODUCTION_STAGES_USE_MOTION } from '../src/engines/motion/modes.js';
import { PRODUCTION_STAGES_USE_GARMENT_PHYSICS } from '../src/engines/physics/garment/modes.js';
import { PRODUCTION_STAGES_USE_CHARACTER_DETAIL } from '../src/engines/character-detail/modes.js';
import { visualShotKey } from '../src/pipeline/cache.js';
import { PermanentError } from '../src/pipeline/cache.js';
import {
  CHARACTER_PREPARATION_SCHEMA,
  CharacterPreparationError,
  UPSTREAM_ENGINES,
  UPSTREAM_LIMITATIONS,
  inspectCharacters,
  productionFlagOf,
  upstreamEngines,
  prepareCharacters,
  type CharacterPreparation,
  type CharacterPreparationOptions,
} from '../src/pipeline/character-production.js';
import { ENGINES } from '../src/pipeline/engines.js';
import type { EngineManifest } from '../src/core/engine.js';
import { clone, loadArchive001 } from './helpers.js';
import { writeGeneratedBody } from './helpers/generated-body.js';
import { pinned } from './helpers/pinned.js';

const REPO = path.join(import.meta.dirname, '..');
const testbed = (id: string): ProductionSpec => parseProductionSpec(JSON.parse(fs.readFileSync(path.join(REPO, 'testbeds', id, 'project.json'), 'utf8')));
const OPERATOR_BODY = 'config/characters/testbed/testbed-operator-athletic.json';
const SECURITY_BODY = 'config/characters/testbed/testbed-security-heavy.json';
const APPEARANCE = 'config/characters/e2e/runs/e2e-01.json';
const RIG = JSON.parse(fs.readFileSync(path.join(REPO, 'tests', 'fixtures', 'motion', 'makehuman-rig.json'), 'utf8')) as { bones: string[] };
const SECTIONS = [
  'identity',
  'body',
  'rig',
  'animation',
  'deformation',
  'appearance',
  'hair',
  'equipment',
  'visibility',
  'collision',
  'renderers',
  'usedBy',
  'substitutions',
  'limitations',
  'validation',
  'key',
] as const;
const QUIET = new Logger('test', { quiet: true });
/** identity models and Cycles off, whatever the session sets */
const OFF: CharacterPreparationOptions = { env: {}, log: QUIET };

let out: string;
let makehuman: string;
beforeEach(() => {
  out = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-char-prep-'));
  makehuman = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-char-mh-'));
  vi.stubEnv('FAE_OUTPUT_DIR', out);
  // the bodies here are placeholders: no Blender of this machine may be started to measure one
  vi.stubEnv('FAE_BLENDER', path.join(out, 'no-such-blender'));
  vi.stubEnv('FAE_MAKEHUMAN_DIR', makehuman);
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(out, { recursive: true, force: true });
  fs.rmSync(makehuman, { recursive: true, force: true });
});

/** The MakeHuman default skeleton as `default.mhskel` (its bone names from the committed rig fixture), minus `drop`. */
function writeSkeleton(drop: string[] = []) {
  const bones = Object.fromEntries(RIG.bones.filter((b) => !drop.includes(b)).map((b) => [b, { head: `${b}____head`, tail: `${b}____tail`, parent: null }]));
  fs.writeFileSync(path.join(makehuman, 'default.mhskel'), JSON.stringify({ name: 'fixture', bones }));
}

/** A generated body as the generator leaves it, with these gates and geometry hash (after writeSkeleton: the skeleton is one of the files it is built from). */
function writeBody(spec: string, o: { c1?: boolean; c4?: boolean; c10?: boolean; blend?: boolean; geometryHash?: string } = {}) {
  const ref = generatedBodyRef(spec);
  const gate = (pass: boolean) => ({ pass, checks: [] });
  const report = {
    c1: gate(o.c1 ?? true),
    c4: gate(o.c4 ?? true),
    c10: gate(o.c10 ?? false),
    result: { geometryHash: o.geometryHash ?? `geo-${ref.requestHash}` },
    artifact: { domain: 'character-body', id: ref.id, version: '1.5.0' },
  };
  return writeGeneratedBody(spec, report, { blend: o.blend });
}

const contractOf = (p: CharacterPreparation, cast: string) => p.contracts.find((c) => c.identity.cast === cast)!;
const filesUnder = (dir: string): string[] => fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort();

describe('character production contract: shape', () => {
  it("ARCHIVE 001's cast, read from its spec file: one contract per cast member, every section, references only", () => {
    const spec = loadArchive001();
    const bytes = fs.readFileSync(path.join(REPO, 'projects', spec.id, 'project.json'));
    const p = inspectCharacters(spec, OFF);
    expect(p.record).toMatchObject({ schema: CHARACTER_PREPARATION_SCHEMA, project: spec.id, mode: 'inspect', backends: 'candidates', refusals: [] });
    expect(p.contracts.map((c) => c.identity.cast)).toEqual(['lead', 'tech']);
    for (const c of p.contracts) {
      expect(Object.keys(c).sort()).toEqual(['schema', ...SECTIONS].sort());
      expect(c.schema).toBe(CHARACTER_PRODUCTION_SCHEMA);
      const lib = characters[c.identity.character];
      expect(c).toMatchObject({
        body: { threejs: 'procedural-library', cinematic: 'none' },
        rig: { threejs: 'procedural-runtime-rig' },
        deformation: { skinning: 'renderer-native', correctives: 'none', upstream: [`deformation@${deformationManifest.version}`] },
        visibility: { lod: 'none', plan: 'off' },
        renderers: { threejs: { representation: 'procedural' }, cycles: { supported: false } },
        validation: { state: 'ready', issues: [] },
        substitutions: [],
      });
      expect(c.rig.cinematic).toBeUndefined();
      expect(c.equipment).toEqual({ headgear: lib.outfit.headgear, gear: lib.outfit.gear, held: expect.any(Array) });
      // references, never copies: no colour, body number or description of the library definition is in the record
      const json = JSON.stringify(c);
      for (const v of [lib.skin, lib.outfit.primary, lib.outfit.secondary, lib.outfit.accent, lib.description, lib.name]) expect(json, String(v)).not.toContain(v);
      expect(c.limitations.map((l) => l.id)).toContain('lod-none');
      expect(c.usedBy.every((u) => u.backend === 'threejs' && u.representation === 'procedural')).toBe(true);
    }
    expect(contractOf(p, 'lead').equipment.held).toEqual(['flashlight']);
    expect(contractOf(p, 'lead').collision.interactions).toEqual(['held:flashlight', 'kinematic:type']);
    expect(contractOf(p, 'lead').animation.clips).toEqual(['look', 'recoil', 'stare', 'type', 'walk']);
    // read only: the spec file and the output directory are untouched
    expect(fs.readFileSync(path.join(REPO, 'projects', spec.id, 'project.json')).equals(bytes)).toBe(true);
    expect(filesUnder(out)).toEqual([]);
  });

  it('testbed-generated-body: the library body, two generated bodies, the generator and the gates by reference', () => {
    writeBody(OPERATOR_BODY, { geometryHash: 'g-op' });
    writeBody(SECURITY_BODY, { geometryHash: 'g-sec' });
    const before = filesUnder(out);
    const p = inspectCharacters(testbed('testbed-generated-body'), OFF);
    expect(filesUnder(out)).toEqual(before);
    const op = contractOf(p, 'operator');
    const ref = generatedBodyRef(OPERATOR_BODY);
    expect(op.body).toEqual({
      threejs: 'procedural-library',
      cinematic: 'generated',
      generated: {
        spec: OPERATOR_BODY,
        requestHash: ref.requestHash,
        generator: 'mh-skeletal@1.5.0',
        state: 'ready',
        geometryHash: 'g-op',
        artifact: 'character-body/testbed-operator-athletic@1.5.0',
      },
    });
    expect(op.validation.gates).toEqual([
      { id: 'C1', verdict: 'pass' },
      { id: 'C4', verdict: 'pass' },
      { id: 'C10', verdict: 'fail', detail: 'reported, not refused' },
    ]);
    expect(op.appearance.costume).toEqual({ threejs: 'library-outfit:biosuit', cycles: 'sealed-suit@0.2.0:operator' });
    expect(op.hair).toMatchObject({ cycles: 'covered by the sealed-suit helmet', dynamics: 'none', upstream: [`character-detail@${detailManifest.version}`] });
    expect(op.equipment.helmet).toBe('halo');
    expect(contractOf(p, 'researcher').body).toEqual({ threejs: 'procedural-library', cinematic: 'makehuman-macro' });
    // the body's measurements, the report's checks and the cinematic body numbers are not copied in
    const json = JSON.stringify(p.record);
    expect(json).not.toContain('"measurements"');
    expect(json).not.toContain('"muscle"');
  });
});

describe('character production contract: states needs-generation → ready → refused (temporary output directory)', () => {
  it('follows the generated bodies on disk', () => {
    const spec = testbed('testbed-generated-body');
    const states = () => Object.fromEntries(inspectCharacters(spec, OFF).contracts.map((c) => [c.identity.cast, c.validation.state]));
    expect(states()).toEqual({ researcher: 'ready', operator: 'needs-generation', security: 'needs-generation' });
    writeBody(OPERATOR_BODY);
    expect(states()).toEqual({ researcher: 'ready', operator: 'ready', security: 'needs-generation' });
    writeBody(SECURITY_BODY);
    expect(states()).toEqual({ researcher: 'ready', operator: 'ready', security: 'ready' });
    writeBody(SECURITY_BODY, { c1: false });
    const p = inspectCharacters(spec, OFF);
    expect(contractOf(p, 'security').validation).toMatchObject({
      state: 'refused',
      issues: [{ cast: 'security', field: 'cast[].body', reason: `generated body ${SECURITY_BODY} fails C1: a production never draws it`, remedy: expect.stringContaining('passes C1 and C4') }],
    });
    expect(p.record.refusals).toHaveLength(1);
  });

  it('a generated body whose report cannot be read: refused with its request (not "needs-generation"), as ensureGeneratedBodies would throw on it', () => {
    const spec = testbed('testbed-generated-body');
    writeBody(OPERATOR_BODY);
    const ref = writeBody(SECURITY_BODY);
    fs.writeFileSync(path.join(ref.dir, 'report.json'), '{"c1": {"pass": tr');
    const c = contractOf(inspectCharacters(spec, OFF), 'security');
    expect(c.body.generated).toEqual({ spec: SECURITY_BODY, requestHash: ref.requestHash, generator: 'mh-skeletal@1.5.0', state: 'unreadable' });
    expect(c.validation.state).toBe('refused');
    expect(c.validation.issues).toEqual([expect.objectContaining({ cast: 'security', field: 'cast[].body', reason: expect.stringContaining(ref.dir) })]);
  });

  it('prepareCharacters with ready bodies and identity models off: contracts ready, nothing built, stand-ins recorded, nothing thrown', async () => {
    writeSkeleton();
    writeBody(OPERATOR_BODY);
    writeBody(SECURITY_BODY);
    const before = filesUnder(out);
    const p = await prepareCharacters(testbed('testbed-generated-body'), OFF);
    expect(filesUnder(out)).toEqual(before);
    expect(p.record.mode).toBe('prepare');
    expect(p.models).toEqual({});
    expect(p.contracts.map((c) => c.validation.state)).toEqual(['ready', 'ready', 'ready']);
    // the rig was checked for the cast members a Blender build uses (their generated bodies)
    expect(contractOf(p, 'operator').rig.cinematic).toMatchObject({ check: 'pass', issues: [] });
    expect(contractOf(p, 'researcher').rig.cinematic).toMatchObject({ check: 'not-needed' });
    // every shot asked for Cycles, which is off: each falls back, and each cinematic cast member stands in procedurally
    const kinds = p.substitutions.map((s) => `${s.cast}:${s.kind}:${s.shots.join(',')}`).sort();
    expect(kinds).toEqual([
      'operator:backend-fallback:S02',
      'operator:procedural-stand-in:S02',
      'researcher:backend-fallback:S01',
      'researcher:procedural-stand-in:S01',
      'security:backend-fallback:S03',
      'security:procedural-stand-in:S03',
    ]);
    const stand = p.substitutions.find((s) => s.cast === 'operator' && s.kind === 'procedural-stand-in')!;
    expect(stand.reason).toMatch(/threejs\.cinematicIdentities is off/);
    expect(stand.requested).toContain(`generated body ${generatedBodyRef(OPERATOR_BODY).requestHash}`);
    expect(contractOf(p, 'operator').limitations.map((l) => l.id)).toContain('procedural-stand-in');
    // the inspection predicted the same contracts (only the mode differs)
    const inspected = inspectCharacters(testbed('testbed-generated-body'), OFF);
    expect(inspected.contracts).toEqual(p.contracts);
    expect(inspected.substitutions).toEqual(p.substitutions);
  });

  it('with the backend plan given: a Cycles shot draws the cinematic build and needs the rig; no stand-in for it', async () => {
    writeSkeleton();
    writeBody(OPERATOR_BODY);
    writeBody(SECURITY_BODY);
    const p = await prepareCharacters(testbed('testbed-generated-body'), { ...OFF, backends: { shots: { S01: { backend: 'cycles' }, S02: { backend: 'threejs' }, S03: { backend: 'threejs' } } } });
    expect(p.record.backends).toBe('plan');
    expect(contractOf(p, 'researcher').usedBy).toEqual([{ shot: 'S01', backend: 'cycles', representation: 'cinematic-build' }]);
    expect(contractOf(p, 'researcher').rig.cinematic).toMatchObject({ check: 'pass' });
    expect(contractOf(p, 'researcher').substitutions).toEqual([]);
    expect(p.substitutions.filter((s) => s.kind === 'backend-fallback')).toEqual([]);
  });
});

describe('character production: refusals name the cast member, the field and the remedy', () => {
  const look = (body: string, appearance: string): LookApprovals => ({
    schema: '0.1.0',
    approvals: [
      {
        character: body,
        appearance,
        key: lookApprovalKey(JSON.parse(fs.readFileSync(path.join(REPO, body), 'utf8')), readAppearanceFile(appearance)),
        approvedBy: 'owner',
        date: '2026-12-18',
        sheets: [],
      },
    ],
  });
  const generated = () => testbed('testbed-generated-body');
  const withCast = (spec: ProductionSpec, id: string, patch: Partial<ProductionSpec['cast'][number]>) => ({ ...spec, cast: spec.cast.map((m) => (m.id === id ? { ...m, ...patch } : m)) });
  const CASES: Array<{ name: string; spec: () => ProductionSpec; cast: string; field: string; reason: RegExp; remedy: RegExp; setup?: () => void; approvals?: () => LookApprovals }> = [
    {
      name: 'protected production with a generated body',
      spec: () => withCast(clone(loadArchive001()), 'lead', { body: OPERATOR_BODY }),
      cast: 'lead',
      field: 'cast[].body',
      reason: /archive-001-the-last-signal is a protected production/,
      remedy: /remove cast\[\]\.body/,
    },
    {
      name: 'stature differs from the library height',
      spec: () => withCast(generated(), 'operator', { body: 'config/characters/benchmark/bench-02-petite-slim.json' }),
      cast: 'operator',
      field: 'cast[].body',
      reason: /^stature 1\.55 m differs from operator-ops11's height 1\.79 m/,
      remedy: /stature equals the library character's height within 5 mm/,
    },
    {
      name: 'unreadable character spec',
      spec: () => withCast(generated(), 'operator', { body: 'config/characters/no-such-spec.json' }),
      cast: 'operator',
      field: 'cast[].body',
      reason: /no-such-spec\.json/,
      remedy: /readable character spec/,
    },
    {
      name: 'no cinematic build',
      spec: () => ({ ...generated(), cast: [...generated().cast, { id: 'lead', character: 'ilse-maren', role: 'Lead', body: OPERATOR_BODY }] }),
      cast: 'lead',
      field: 'cast[].body',
      reason: /character "ilse-maren" has no cinematic build/,
      remedy: /cinematic build/,
    },
    {
      name: 'appearance without a generated body',
      spec: () => withCast(generated(), 'researcher', { appearance: APPEARANCE }),
      cast: 'researcher',
      field: 'cast[].appearance',
      reason: /name one in cast\[\]\.body/,
      remedy: /name a generated body in cast\[\]\.body/,
    },
    {
      name: 'look not approved',
      spec: () => withCast(generated(), 'operator', { appearance: APPEARANCE }),
      cast: 'operator',
      field: 'cast[].appearance',
      reason: /look not approved .*no approval on record/,
      remedy: /the owner reviews the sheets/,
      approvals: () => ({ schema: '0.1.0', approvals: [] }),
    },
    {
      name: 'approved but not drawn',
      spec: () => withCast(generated(), 'operator', { appearance: APPEARANCE }),
      cast: 'operator',
      field: 'cast[].appearance',
      reason: /approved \(2026-12-18\), but the production renderers do not draw generated clothing and hair yet/,
      remedy: /remove cast\[\]\.appearance until the production renderers draw/,
      approvals: () => look(OPERATOR_BODY, APPEARANCE),
    },
    {
      name: 'generated body fails C1 or C4',
      spec: generated,
      cast: 'security',
      field: 'cast[].body',
      reason: /fails C4: a production never draws it/,
      remedy: /passes C1 and C4/,
      setup: () => writeBody(SECURITY_BODY, { c4: false }),
    },
    {
      name: 'generation report that cannot be read',
      spec: generated,
      cast: 'security',
      field: 'cast[].body',
      reason: /^the generation report in .* cannot be read \(/,
      remedy: /delete that directory/,
      setup: () => fs.writeFileSync(path.join(writeBody(SECURITY_BODY).dir, 'report.json'), '{"c1": {"pass": tr'),
    },
    {
      name: 'rig without a bone the Blender modules address',
      spec: generated,
      cast: 'operator',
      field: 'rig',
      reason: /lacks 1 bone the Blender modules address \(lowerarm02\.L\); needed for the generated body/,
      remedy: /restore the MakeHuman default skeleton/,
      setup: () => writeSkeleton(['lowerarm02.L']),
    },
    {
      name: 'protected production with an appearance',
      spec: () => withCast(clone(loadArchive001()), 'tech', { appearance: APPEARANCE }),
      cast: 'tech',
      field: 'cast[].appearance',
      reason: /is a protected production; its characters keep the costumes/,
      remedy: /remove cast\[\]\.appearance/,
    },
    {
      name: 'unknown library character',
      spec: () => ({ ...generated(), cast: [...generated().cast, { id: 'ghost', character: 'no-such-character', role: 'Ghost' }] }),
      cast: 'ghost',
      field: 'cast[].character',
      reason: /unknown library character "no-such-character"/,
      remedy: /cast a character of the library/,
    },
  ];

  for (const c of CASES)
    it(`${c.name}: refused by inspection, thrown by preparation before anything is built`, async () => {
      if (!c.setup || c.field !== 'rig') writeSkeleton();
      writeBody(OPERATOR_BODY);
      writeBody(SECURITY_BODY);
      c.setup?.();
      const opts = { ...OFF, ...(c.approvals ? { approvals: c.approvals() } : {}) };
      const spec = c.spec();
      const inspected = inspectCharacters(spec, opts);
      const mine = inspected.record.refusals.filter((r) => r.cast === c.cast);
      expect(mine, JSON.stringify(inspected.record.refusals)).toHaveLength(1);
      expect(mine[0].field).toBe(c.field);
      expect(mine[0].reason).toMatch(c.reason);
      expect(mine[0].remedy).toMatch(c.remedy);
      if (c.field !== 'cast[].character') expect(contractOf(inspected, c.cast).validation.state).toBe('refused');
      const before = filesUnder(out);
      const err = await prepareCharacters(spec, opts).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(CharacterPreparationError);
      expect(err).toBeInstanceOf(PermanentError);
      const e = err as CharacterPreparationError;
      expect(e.refusals.filter((r) => r.cast === c.cast)).toEqual(mine);
      expect(e.message).toContain(`cast "${c.cast}" ${c.field}: `);
      expect(e.message).toContain(`Remedy: ${mine[0].remedy}`);
      expect(filesUnder(out)).toEqual(before);
    });

  it('a failure that is not a refusal (no Blender to generate a body with) is passed on unchanged', async () => {
    writeSkeleton();
    writeBody(SECURITY_BODY);
    // the operator's body is missing, so ensureGeneratedBodies generates it; the Blender named here does not exist, so
    // the generator throws before starting anything, and that error (not a refusal) reaches the caller as it is
    vi.stubEnv('FAE_BLENDER', path.join(makehuman, 'no-such-blender'));
    const err = await prepareCharacters(testbed('testbed-generated-body'), { ...OFF }).then(
      () => undefined,
      (e: unknown) => e as Error,
    );
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(CharacterPreparationError);
    expect(err!.message).toMatch(/no-such-blender|Blender/);
  });
});

describe('character production: multiple configurations', () => {
  const SPEC_FILES = fs
    .readdirSync(path.join(REPO, 'config', 'characters'), { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.json'))
    .map((f) => `config/characters/${f}`)
    .filter((f) => {
      try {
        cs.parseCharacterSpec(JSON.parse(fs.readFileSync(path.join(REPO, f), 'utf8')));
        return true;
      } catch {
        return false;
      }
    })
    .sort();

  it('every character spec under config/characters/: distinct request hashes and contract keys; the one without a body request is refused', () => {
    expect(SPEC_FILES).toHaveLength(17);
    const base = testbed('testbed-generated-body');
    const rows = SPEC_FILES.map((body) => {
      const c = contractOf(inspectCharacters({ ...base, cast: base.cast.map((m) => (m.id === 'operator' ? { ...m, body } : m)) }, OFF), 'operator');
      return { body, c };
    });
    const built = rows.filter((r) => r.c.body.generated?.state !== 'unreadable');
    expect(built).toHaveLength(16);
    expect(new Set(built.map((r) => r.c.body.generated!.requestHash)).size).toBe(16);
    expect(new Set(built.map((r) => r.c.key)).size).toBe(16);
    expect(built.every((r) => r.c.body.generated!.generator === 'mh-skeletal@1.5.0')).toBe(true);
    const unbuilt = rows.filter((r) => r.c.body.generated?.state === 'unreadable');
    expect(unbuilt.map((r) => r.body)).toEqual(['config/characters/example-senior-biotechnologist.json']);
    expect(unbuilt[0].c.validation.state).toBe('refused');
    // no request can be computed from it, and none is made up
    expect(unbuilt[0].c.body.generated).toEqual({ spec: 'config/characters/example-senior-biotechnologist.json', state: 'unreadable' });
    expect(unbuilt[0].c.validation.issues[0].reason).toMatch(/generator/);
    // different statures are supported only where they match the library height: the rest are refused, by name
    const statureRefused = built.filter((r) => r.c.validation.issues.some((i) => /^stature /.test(i.reason)));
    expect(statureRefused.length).toBeGreaterThan(10);
    expect(built.find((r) => r.body === OPERATOR_BODY)!.c.validation.issues).toEqual([]);
  });

  it('one library character cast twice: two contracts, one configuration, one shared identity model; neither shares state', () => {
    const base = testbed('testbed-hybrid-control');
    const spec = { ...base, cast: [...base.cast, { id: 'operator-2', character: 'operator-ops11', role: 'Second operator' }] };
    const p = inspectCharacters(spec, OFF);
    const [a, b] = [contractOf(p, 'operator'), contractOf(p, 'operator-2')];
    expect(a.key).toBe(b.key);
    expect(a.renderers.threejs.model).toBe(b.renderers.threejs.model);
    expect(a.identity.cast).not.toBe(b.identity.cast);
    expect(a).not.toBe(b);
    expect(a.usedBy.length).toBeGreaterThan(0);
    expect(b.usedBy).toEqual([]);
  });

  it('cast order changes no contract and no key', () => {
    const spec = testbed('testbed-hybrid-control');
    const reversed = { ...spec, cast: [...spec.cast].reverse() };
    const byCast = (p: CharacterPreparation) => Object.fromEntries(p.contracts.map((c) => [c.identity.cast, c]));
    expect(byCast(inspectCharacters(reversed, OFF))).toEqual(byCast(inspectCharacters(spec, OFF)));
  });

  it('collision.footContact names the locomotion that holds the feet, not the ignored contact model', () => {
    const archive = loadArchive001();
    expect(contractOf(inspectCharacters(archive, OFF), 'lead').collision.footContact).toBe('locomotion 2.0.0 (plan)');
    expect(
      contractOf(
        pinned(archive.id, () => inspectCharacters(archive, OFF)),
        'lead',
      ).collision.footContact,
    ).toBe('legacy 1.0.0 (pinned)');
    const spec = testbed('testbed-hybrid-control');
    expect(contractOf(inspectCharacters(spec, OFF), 'operator').collision.footContact).toBe('locomotion 2.0.0 (plan)');
    expect(contractOf(inspectCharacters({ ...spec, animation: { contact: 2 } }, OFF), 'operator').collision.footContact).toBe('locomotion 2.0.0 (plan)');
  });

  it('several characters in one scene, equipment and actions per cast member: testbed-hybrid-control', () => {
    const p = inspectCharacters(testbed('testbed-hybrid-control'), OFF);
    expect(contractOf(p, 'operator').animation.clips).toEqual(['operate', 'press', 'sit']);
    expect(contractOf(p, 'operator').animation.cyclesBlockers).toEqual({ S01: ['actions not implemented in the Blender acting library: operate'] });
    expect(contractOf(p, 'researcher').equipment.held).toEqual(['tablet']);
    expect(contractOf(p, 'researcher').collision.interactions).toEqual(['tablet-grip:legacy (each renderer its own)']);
    expect(contractOf(p, 'security').collision.interactions).toEqual([]);
    const grips = inspectCharacters(testbed('testbed-tablet-grip'), OFF);
    expect(contractOf(grips, 'operator').collision.interactions).toEqual([
      'tablet-grip:carry@' + TABLET_GRIPS.carry.version,
      'tablet-grip:legacy (each renderer its own)',
      'tablet-grip:read@' + TABLET_GRIPS.read.version,
    ]);
  });
});

describe('character production: isolation', () => {
  it('the library, the appearance catalogue and the sockets are byte-equal before and after; returned records are frozen and not shared', async () => {
    writeSkeleton();
    writeBody(OPERATOR_BODY);
    writeBody(SECURITY_BODY);
    const snap = () => JSON.stringify({ characters, APPEARANCE_CATALOG, APPEARANCE_SOCKETS, sockets: cs.SOCKETS, TABLET_GRIPS });
    const before = snap();
    const libraryFrozen = Object.isFrozen(characters['operator-ops11']) || Object.isFrozen(characters['operator-ops11'].outfit.gear);
    const spec = testbed('testbed-generated-body');
    const a = await prepareCharacters(spec, OFF);
    const b = inspectCharacters(spec, OFF);
    const c = await prepareCharacters(spec, OFF);
    expect(snap()).toBe(before);
    expect(Object.isFrozen(characters['operator-ops11']) || Object.isFrozen(characters['operator-ops11'].outfit.gear)).toBe(libraryFrozen);
    expect(libraryFrozen).toBe(false);
    for (const p of [a, b]) {
      expect(Object.isFrozen(p) && Object.isFrozen(p.record) && Object.isFrozen(p.contracts) && Object.isFrozen(p.models)).toBe(true);
      const op = contractOf(p, 'operator') as CharacterProductionContract & { key: string };
      expect(() => ((op as { key: string }).key = 'x')).toThrow(TypeError);
      expect(() => (op.equipment.gear as string[]).push('radio')).toThrow(TypeError);
      expect(() => ((op.validation.gates[0] as { verdict: string }).verdict = 'pass')).toThrow(TypeError);
      expect(() => (p.contracts as CharacterProductionContract[]).pop()).toThrow(TypeError);
    }
    // two preparations: equal content, separate objects
    expect(c.contracts).toEqual(a.contracts);
    expect(contractOf(c, 'operator')).not.toBe(contractOf(a, 'operator'));
    expect(contractOf(c, 'operator').equipment.gear).not.toBe(characters['operator-ops11'].outfit.gear);
  });
});

describe('character production: keys', () => {
  const RUNTIME = '0123456789abcdef';
  const keys = (spec: ProductionSpec, env: NodeJS.ProcessEnv = {}) => Object.fromEntries(inspectCharacters(spec, { ...OFF, env }).contracts.map((c) => [c.identity.cast, c.key]));
  const shotKeys = (spec: ProductionSpec) => Object.fromEntries(spec.shots.map((s) => [s.id, visualShotKey(spec, s.id, RUNTIME, 'draft')]));
  const base = () => testbed('testbed-generated-body');
  const withCast = (spec: ProductionSpec, id: string, patch: Partial<ProductionSpec['cast'][number]>) => ({ ...spec, cast: spec.cast.map((m) => (m.id === id ? { ...m, ...patch } : m)) });
  const VARIANTS: Array<[string, () => ProductionSpec, boolean]> = [
    ['another generated body', () => withCast(base(), 'operator', { body: SECURITY_BODY }), true],
    ['another library character', () => withCast(base(), 'researcher', { character: 'operator-ops11' }), true],
    ['the generated body removed', () => withCast(base(), 'security', { body: undefined }), true],
    ['an appearance (refused, never drawn)', () => withCast(base(), 'operator', { appearance: APPEARANCE }), false],
    ['another role text', () => withCast(base(), 'operator', { role: 'Night operator' }), false],
    ['the cast order', () => ({ ...base(), cast: [...base().cast].reverse() }), false],
  ];

  for (const [name, variant, changes] of VARIANTS)
    it(`contract key differs ⇔ visualShotKey differs: ${name}`, () => {
      const [a, b] = [base(), variant()];
      const [ka, kb, sa, sb] = [keys(a), keys(b), shotKeys(a), shotKeys(b)];
      let changed = 0;
      for (const shot of a.shots) {
        const contractChanged = shot.characters.some((c) => ka[c.cast] !== kb[c.cast]);
        expect(sa[shot.id] !== sb[shot.id], `${shot.id}`).toBe(contractChanged);
        if (contractChanged) changed++;
      }
      expect(changed > 0).toBe(changes);
    });

  it('FAE_CHARACTER_DETAIL=validation changes no contract and no key', () => {
    const spec = base();
    const plain = inspectCharacters(spec, OFF);
    const detail = inspectCharacters(spec, { ...OFF, env: { FAE_CHARACTER_DETAIL: 'validation' } });
    expect(detail.contracts).toEqual(plain.contracts);
    const before = shotKeys(spec);
    vi.stubEnv('FAE_CHARACTER_DETAIL', 'validation');
    expect(shotKeys(spec)).toEqual(before);
    expect(keys(spec, process.env)).toEqual(keys(spec));
  });
});

describe('character production: upstream engines and limitations', () => {
  it('UPSTREAM_ENGINES names the four validation-only engines, their flags, and consumed equal to each flag', () => {
    const flags: Record<string, boolean> = { PRODUCTION_STAGES_USE_DEFORMATION, PRODUCTION_STAGES_USE_MOTION, PRODUCTION_STAGES_USE_GARMENT_PHYSICS, PRODUCTION_STAGES_USE_CHARACTER_DETAIL };
    expect(UPSTREAM_ENGINES.map((u) => u.flag).sort()).toEqual(Object.keys(flags).sort());
    for (const u of UPSTREAM_ENGINES) {
      expect(u.consumed, u.flag).toBe(flags[u.flag]);
      expect(u.consumed).toBe(false);
    }
    const manifests = [deformationManifest, motionManifest, physicsManifest, detailManifest];
    const byEngine = <T extends { engine?: string; id?: string }>(xs: readonly T[]) => [...xs].sort((a, b) => (a.engine ?? a.id)!.localeCompare((b.engine ?? b.id)!));
    expect(byEngine(UPSTREAM_ENGINES).map((u) => [u.ref, u.contract])).toEqual(byEngine(manifests).map((m) => [`${m.id}@${m.version}`, m.contract]));
    expect(Object.isFrozen(UPSTREAM_ENGINES) && Object.isFrozen(UPSTREAM_ENGINES[0].limitations)).toBe(true);
  });

  it("UPSTREAM_ENGINES, derived from the manifests' activation, equals the static table it replaced (base c9d5d6e), in the registry order", () => {
    // the table as it stood before the derivation, written out: engine, flag, consumed, limitations (ref and contract
    // came from the manifests then as now)
    const TABLE = [
      { engine: 'deformation', flag: 'PRODUCTION_STAGES_USE_DEFORMATION', consumed: false, limitations: ['H1', 'H2', 'C10'] },
      { engine: 'motion', flag: 'PRODUCTION_STAGES_USE_MOTION', consumed: false, limitations: ['motion-running', 'motion-grasp'] },
      { engine: 'physics', flag: 'PRODUCTION_STAGES_USE_GARMENT_PHYSICS', consumed: false, limitations: ['C5'] },
      { engine: 'character-detail', flag: 'PRODUCTION_STAGES_USE_CHARACTER_DETAIL', consumed: false, limitations: ['hair-dynamics'] },
    ];
    const manifest = (id: string) => ENGINES.find((m) => m.id === id)!;
    const expected = TABLE.map((t) => ({ ...t, ref: `${t.engine}@${manifest(t.engine).version}`, contract: manifest(t.engine).contract }));
    const sorted = <T extends { engine: string }>(xs: readonly T[]) => [...xs].sort((a, b) => a.engine.localeCompare(b.engine));
    expect(sorted(UPSTREAM_ENGINES)).toEqual(sorted(expected));
    // the order is the registry's (the record lists them in it)
    expect(UPSTREAM_ENGINES.map((u) => u.engine)).toEqual(ENGINES.filter((m) => m.activation.switch === 'run-mode').map((m) => m.id));
    // every run-mode engine has its limitations named (a new one without an entry would contribute none)
    for (const m of ENGINES.filter((x) => x.activation.switch === 'run-mode')) expect(UPSTREAM_LIMITATIONS[m.id], m.id).toBeDefined();
    expect(Object.keys(UPSTREAM_LIMITATIONS).sort()).toEqual(TABLE.map((t) => t.engine).sort());
  });

  it('upstreamEngines follows a manifest: a run-mode engine is listed with its flag and production value; other switches are not', () => {
    const runMode = (id: string, env: string, production: boolean): EngineManifest =>
      ({ ...deformationManifest, id, version: '9.8.7', contract: `${id}/9`, activation: { switch: 'run-mode', env, production, opensWith: 'a test' } }) as EngineManifest;
    const listed = upstreamEngines([runMode('deformation', 'FAE_DEFORMATION', true), { ...ENGINES[0] }, runMode('newcomer', 'FAE_NEWCOMER', false)]);
    expect(listed).toEqual([
      { engine: 'deformation', ref: 'deformation@9.8.7', contract: 'deformation/9', flag: 'PRODUCTION_STAGES_USE_DEFORMATION', consumed: true, limitations: ['H1', 'H2', 'C10'] },
      { engine: 'newcomer', ref: 'newcomer@9.8.7', contract: 'newcomer/9', flag: 'PRODUCTION_STAGES_USE_NEWCOMER', consumed: false, limitations: [] },
    ]);
    expect(productionFlagOf('FAE_GARMENT_PHYSICS')).toBe('PRODUCTION_STAGES_USE_GARMENT_PHYSICS');
    // each engine's modes.ts exports its flag under the derived name, with the manifest's production value
    const exported: Record<string, boolean> = { PRODUCTION_STAGES_USE_DEFORMATION, PRODUCTION_STAGES_USE_MOTION, PRODUCTION_STAGES_USE_GARMENT_PHYSICS, PRODUCTION_STAGES_USE_CHARACTER_DETAIL };
    for (const m of [deformationManifest, motionManifest, physicsManifest, detailManifest]) {
      const a = m.activation as { env: string; production: boolean };
      expect(exported[productionFlagOf(a.env)], m.id).toBe(a.production);
    }
  });

  it('the new production files load no validation-only engine; the contract module imports the character engine and core only', () => {
    const prep = fs.readFileSync(path.join(REPO, 'src/pipeline/character-production.ts'), 'utf8');
    const contract = fs.readFileSync(path.join(REPO, 'src/engines/character/production-contract.ts'), 'utf8');
    for (const [f, text] of [
      ['character-production.ts', prep],
      ['production-contract.ts', contract],
    ])
      expect(text, f).not.toMatch(/engines\/(deformation|physics|motion|character-detail)\/|modes\.js/);
    const imports = [...contract.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
    expect(
      imports.every((i) => i.startsWith('../../core/') || /^\.\/[a-z-]+\.js$/.test(i)),
      imports.join(', '),
    ).toBe(true);
  });

  it('every limitation a contract names has a tracked source document, which holds the text the statement rests on', () => {
    const flat = (t: string) => t.replace(/\s+/g, ' ');
    for (const [id, l] of Object.entries(LIMITATIONS)) {
      expect(fs.existsSync(path.join(REPO, l.source)), `${id}: ${l.source}`).toBe(true);
      expect(flat(fs.readFileSync(path.join(REPO, l.source), 'utf8')), `${id}: ${l.quote}`).toContain(flat(l.quote));
    }
    // the statement says what its source says: approximate dynamics, not kinematics
    expect(LIMITATIONS['hair-dynamics'].statement).toContain('not a physical hair simulation');
    const ids = new Set(Object.keys(LIMITATIONS));
    for (const u of UPSTREAM_ENGINES) for (const l of u.limitations) expect(ids.has(l), l).toBe(true);
    const p = inspectCharacters(testbed('testbed-generated-body'), OFF);
    for (const c of p.contracts) {
      expect(c.limitations.every((l) => ids.has(l.id))).toBe(true);
      expect(c.limitations.map((l) => l.id)).toEqual(expect.arrayContaining(['lod-none', 'sealed-suit-only', 'H1', 'C10', 'C5', 'hair-dynamics', 'motion-running']));
    }
  });
});

describe('stale character statements (fixed with the contract)', () => {
  it("the domain audit names the body generator's current version", () => {
    const body = DOMAIN_AUDIT.find((d) => d.domain === 'character-body')!;
    expect(body.has).toContain(`mh-skeletal ${cs.BODY_PROVIDERS['mh-skeletal'].version}`);
  });

  it('PRODUCTION_APPEARANCE.md names only appearance and character files that exist', () => {
    const doc = fs.readFileSync(path.join(REPO, 'docs/character-system/PRODUCTION_APPEARANCE.md'), 'utf8');
    const named = [...doc.matchAll(/config\/characters\/[A-Za-z0-9_./-]+\.json/g)].map((m) => m[0]);
    expect(named.length).toBeGreaterThan(2);
    for (const f of named) expect(fs.existsSync(path.join(REPO, f)), f).toBe(true);
  });
});
