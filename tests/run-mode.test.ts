/**
 * Run modes of the four validation-only engines (motion, deformation, character detail, garment physics):
 * docs/production/adr/ADR-048-engine-activation.md. Their refusal of production use names Stage III Part VI
 * (global stage 4).
 *
 * Characterisation table. It was written first, against the four separate resolvers as they were before ADR-048, and
 * it must pass unchanged on any later implementation: for each resolver, every combination of {requested mode,
 * environment value, project id (none, empty, ordinary, each protected production), the project's opt-in} gives the
 * same result object or the same error message, word for word. The expected outcome of a case is stated by `expected`
 * below in the order the rules are documented (docs/physics/FEATURE_FLAGS.md "Refusals",
 * docs/deformation/FEATURE_FLAGS.md); the digest pins the whole table, so the rules and the code cannot drift together.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PROTECTED_PRODUCTIONS } from '../src/core/delivery.js';
import { MOTION_RUN_MODE, resolveMotionMode } from '../src/engines/motion/modes.js';
import { DEFORMATION_RUN_MODE, resolveDeformationMode } from '../src/engines/deformation/modes.js';
import { DETAIL_RUN_MODE, resolveDetailMode } from '../src/engines/character-detail/modes.js';
import { GARMENT_RUN_MODE, resolveGarmentMode } from '../src/engines/physics/garment/modes.js';
import { RUN_MODES, resolveRunMode, type RunModeDefinition } from '../src/core/run-mode.js';

interface Request {
  requested?: string;
  projectId?: string;
  projectOptIn?: boolean;
  env?: NodeJS.ProcessEnv;
}

interface Resolver {
  /** prefix of every message */
  label: string;
  /** who "never runs" in a protected production */
  subject: string;
  env: string;
  /** what no production stage consumes yet */
  consumes: string;
  /** the name of the "it does work" switch: the garment resolver calls it `solves` */
  key: 'runs' | 'solves';
  resolve: (r: Request) => object;
}

const RESOLVERS: Resolver[] = [
  { label: 'motion', subject: 'the motion engine', env: 'FAE_MOTION', consumes: 'motion tracks', key: 'runs', resolve: resolveMotionMode },
  { label: 'deformation', subject: 'the deformation engine', env: 'FAE_DEFORMATION', consumes: 'corrected skin', key: 'runs', resolve: resolveDeformationMode },
  { label: 'character-detail', subject: 'the character detail engine', env: 'FAE_CHARACTER_DETAIL', consumes: 'character detail', key: 'runs', resolve: resolveDetailMode },
  { label: 'garment physics', subject: 'garment physics', env: 'FAE_GARMENT_PHYSICS', consumes: 'corrected garment geometry', key: 'solves', resolve: resolveGarmentMode },
];

const MODES = ['disabled', 'preview', 'validation', 'production-opt-in'];
const REQUESTED = [undefined, 'disabled', 'preview', 'validation', 'production-opt-in', '', ' validation', 'Validation', 'on'];
/** undefined: the variable is not set at all */
const ENV_VALUES = [undefined, '', '   ', 'disabled', 'preview', 'validation', ' validation\n', 'production-opt-in', 'on'];
const PROJECT_IDS = [undefined, '', 'some-film', ...PROTECTED_PRODUCTIONS];
const OPT_IN = [undefined, false, true];

interface Case {
  requested?: string;
  envValue?: string;
  projectId?: string;
  projectOptIn?: boolean;
}

function cases(): Case[] {
  const out: Case[] = [];
  for (const requested of REQUESTED)
    for (const envValue of ENV_VALUES) for (const projectId of PROJECT_IDS) for (const projectOptIn of OPT_IN) out.push({ requested, envValue, projectId, projectOptIn });
  return out;
}

const requestOf = (r: Resolver, c: Case): Request => ({
  ...(c.requested !== undefined ? { requested: c.requested } : {}),
  ...(c.projectId !== undefined ? { projectId: c.projectId } : {}),
  ...(c.projectOptIn !== undefined ? { projectOptIn: c.projectOptIn } : {}),
  env: c.envValue !== undefined ? { [r.env]: c.envValue } : {},
});

type Outcome = { result: Record<string, unknown> } | { error: string };

function outcome(r: Resolver, c: Case): Outcome {
  try {
    return { result: { ...r.resolve(requestOf(r, c)) } };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

/** The documented rules, in their order. */
function expected(r: Resolver, c: Case): Outcome {
  const fromEnv = (c.envValue ?? '').trim();
  const mode = c.requested ?? (fromEnv || 'disabled');
  const source = c.requested !== undefined ? 'request' : fromEnv ? 'environment' : 'default';
  if (!MODES.includes(mode)) return { error: `${r.label}: unknown mode "${mode}" (disabled, preview, validation, production-opt-in)` };
  const isProtected = !!c.projectId && (PROTECTED_PRODUCTIONS as readonly string[]).includes(c.projectId);
  if (isProtected && mode !== 'disabled') return { error: `${r.label}: ${c.projectId} is a protected production; ${r.subject} never runs in it` };
  if (mode === 'production-opt-in') {
    if (source === 'environment') return { error: `${r.label}: production use cannot be switched on from the environment; it needs the project's own opt-in` };
    if (!c.projectId || !c.projectOptIn) return { error: `${r.label}: production use needs a project and that project's explicit opt-in` };
    return { error: `${r.label}: no production stage consumes ${r.consumes} yet (Stage III Part VI); use validation` };
  }
  const on = mode !== 'disabled';
  return { result: { mode, source, [r.key]: on, writes: on, feedsRenderer: false } };
}

describe('run modes: characterisation table of the four resolvers', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each(RESOLVERS.map((r) => [r.label, r] as const))('%s: every case gives the documented result or message', (_label, r) => {
    const all = cases();
    expect(all).toHaveLength(REQUESTED.length * ENV_VALUES.length * PROJECT_IDS.length * OPT_IN.length);
    const wrong = all.flatMap((c) => {
      const got = outcome(r, c);
      const want = expected(r, c);
      return JSON.stringify(got) === JSON.stringify(want) ? [] : [`${JSON.stringify(c)}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`];
    });
    expect(wrong).toEqual([]);
  });

  it('the whole table is pinned (a change of any result, message or key order is a behaviour change: ADR-048)', () => {
    const table = RESOLVERS.map((r) => cases().map((c) => [c, outcome(r, c)]));
    const digest = crypto.createHash('sha256').update(JSON.stringify(table)).digest('hex');
    expect(digest).toBe('c9d37f6583d8c8ca8e4330c2394fe623abf61101cdcc2c441405cdbe226448c6');
  });

  it('every kind of outcome occurs in the table (the table is not trivially one answer)', () => {
    for (const r of RESOLVERS) {
      const outs = cases().map((c) => outcome(r, c));
      const errors = new Set(outs.flatMap((o) => ('error' in o ? [o.error.replace(/".*"|archive-\S+/g, '…')] : [])));
      expect(errors.size, r.label).toBe(5);
      const modes = new Set(outs.flatMap((o) => ('result' in o ? [`${o.result.mode}/${o.result.source}`] : [])));
      expect([...modes].sort(), r.label).toEqual([
        'disabled/default',
        'disabled/environment',
        'disabled/request',
        'preview/environment',
        'preview/request',
        'validation/environment',
        'validation/request',
      ]);
    }
  });

  it('the messages, word for word, for one engine', () => {
    const m = (req: Request) => {
      try {
        resolveMotionMode(req);
        return 'no error';
      } catch (e) {
        return (e as Error).message;
      }
    };
    expect(m({ requested: 'fast', env: {} })).toBe('motion: unknown mode "fast" (disabled, preview, validation, production-opt-in)');
    expect(m({ requested: 'preview', projectId: 'archive-002-the-unsent-reply', env: {} })).toBe('motion: archive-002-the-unsent-reply is a protected production; the motion engine never runs in it');
    expect(m({ env: { FAE_MOTION: 'production-opt-in' }, projectId: 'x', projectOptIn: true })).toBe(
      "motion: production use cannot be switched on from the environment; it needs the project's own opt-in",
    );
    expect(m({ requested: 'production-opt-in', projectId: 'x', env: {} })).toBe("motion: production use needs a project and that project's explicit opt-in");
    expect(m({ requested: 'production-opt-in', projectId: 'x', projectOptIn: true, env: {} })).toBe('motion: no production stage consumes motion tracks yet (Stage III Part VI); use validation');
    expect(resolveGarmentMode({ requested: 'validation', env: {} })).toEqual({ mode: 'validation', source: 'request', solves: true, writes: true, feedsRenderer: false });
  });

  it('without an env in the request, each resolver reads the process environment', () => {
    for (const r of RESOLVERS) {
      vi.stubEnv(r.env, ' preview ');
      expect(r.resolve({}), r.label).toEqual({ mode: 'preview', source: 'environment', [r.key]: true, writes: true, feedsRenderer: false });
      vi.stubEnv(r.env, '');
      expect(r.resolve({}), r.label).toEqual({ mode: 'disabled', source: 'default', [r.key]: false, writes: false, feedsRenderer: false });
    }
  });
});

describe('the one resolver (src/core/run-mode.ts)', () => {
  /** a fixture engine, not a real one: no engine's production value may change in Part VI */
  const consumed: RunModeDefinition = {
    label: 'fixture',
    subject: 'the fixture engine',
    env: 'FAE_FIXTURE_MODE',
    modes: RUN_MODES,
    productionConsumer: true,
    notConsumedMessage: 'unused',
  };
  const notConsumed: RunModeDefinition = { ...consumed, productionConsumer: false, notConsumedMessage: 'nothing consumes the fixture yet; use validation' };

  it('an engine whose manifest says a production consumes it accepts an opted-in project, and hands results to a renderer', () => {
    expect(resolveRunMode(consumed, { requested: 'production-opt-in', projectId: 'some-film', projectOptIn: true, env: {} })).toEqual({
      mode: 'production-opt-in',
      source: 'request',
      runs: true,
      writes: true,
      feedsRenderer: true,
    });
    expect(() => resolveRunMode(notConsumed, { requested: 'production-opt-in', projectId: 'some-film', projectOptIn: true, env: {} })).toThrow(
      'fixture: nothing consumes the fixture yet; use validation',
    );
  });

  it('a consumer still never opts in from the environment, without the project, or for a protected production', () => {
    expect(() => resolveRunMode(consumed, { env: { FAE_FIXTURE_MODE: 'production-opt-in' }, projectId: 'some-film', projectOptIn: true })).toThrow(
      "fixture: production use cannot be switched on from the environment; it needs the project's own opt-in",
    );
    expect(() => resolveRunMode(consumed, { requested: 'production-opt-in', env: {} })).toThrow("fixture: production use needs a project and that project's explicit opt-in");
    expect(() => resolveRunMode(consumed, { requested: 'production-opt-in', projectId: 'some-film', projectOptIn: false, env: {} })).toThrow(/explicit opt-in/);
    for (const id of PROTECTED_PRODUCTIONS) {
      expect(() => resolveRunMode(consumed, { requested: 'production-opt-in', projectId: id, projectOptIn: true, env: {} }), id).toThrow(
        `fixture: ${id} is a protected production; the fixture engine never runs in it`,
      );
      expect(resolveRunMode(consumed, { projectId: id, env: {} }).mode).toBe('disabled');
    }
  });

  it('an unknown mode is an error that lists the modes the definition accepts, never a fallback', () => {
    expect(() => resolveRunMode(consumed, { requested: 'fast', env: {} })).toThrow('fixture: unknown mode "fast" (disabled, preview, validation, production-opt-in)');
    const noPreview: RunModeDefinition = { ...consumed, modes: ['disabled', 'validation'] };
    expect(() => resolveRunMode(noPreview, { requested: 'preview', env: {} })).toThrow('fixture: unknown mode "preview" (disabled, validation)');
    expect(resolveRunMode(noPreview, { env: { FAE_FIXTURE_MODE: 'validation' } })).toMatchObject({ mode: 'validation', source: 'environment' });
  });

  it("the four definitions cannot be changed in process: the production gate stays the manifest's value", () => {
    // Before ADR-048 each gate read a module constant (`PRODUCTION_STAGES_USE_* = false`), which no importer can assign.
    // The definitions are exported objects now, so they are frozen: an assignment must not open production-opt-in.
    const optIn = { requested: 'production-opt-in', projectId: 'some-film', projectOptIn: true, env: {} };
    for (const [label, def, resolve] of [
      ['motion', MOTION_RUN_MODE, resolveMotionMode],
      ['deformation', DEFORMATION_RUN_MODE, resolveDeformationMode],
      ['character-detail', DETAIL_RUN_MODE, resolveDetailMode],
      ['garment physics', GARMENT_RUN_MODE, resolveGarmentMode],
    ] as const) {
      expect(Object.isFrozen(def), label).toBe(true);
      expect(() => {
        (def as { productionConsumer: boolean }).productionConsumer = true;
      }, label).toThrow(TypeError);
      expect(() => {
        (def as { env: string }).env = 'FAE_SOMETHING_ELSE';
      }, label).toThrow(TypeError);
      expect(def.productionConsumer, label).toBe(false);
      expect(() => resolve(optIn), label).toThrow(`${label}: no production stage consumes`);
    }
  });

  it('the four engines use it: none of their modes.ts files repeats the rules', () => {
    for (const f of ['src/engines/motion/modes.ts', 'src/engines/deformation/modes.ts', 'src/engines/character-detail/modes.ts', 'src/engines/physics/garment/modes.ts']) {
      const src = fs.readFileSync(f, 'utf8');
      expect(src, f).toMatch(/resolveRunMode\(/);
      expect(src, f).not.toMatch(/PROTECTED_PRODUCTIONS|throw new Error|\.trim\(\)/);
    }
  });
});
