/**
 * Run modes of the four validation-only engines (motion, deformation, character detail, garment physics):
 * docs/production/adr/ADR-048-engine-activation.md.
 *
 * Characterisation table. It was written first, against the four separate resolvers as they were before ADR-048, and
 * it must pass unchanged on any later implementation: for each resolver, every combination of {requested mode,
 * environment value, project id (none, empty, ordinary, each protected production), the project's opt-in} gives the
 * same result object or the same error message, word for word. The expected outcome of a case is stated by `expected`
 * below in the order the rules are documented (docs/physics/FEATURE_FLAGS.md "Refusals",
 * docs/deformation/FEATURE_FLAGS.md); the digest pins the whole table, so the rules and the code cannot drift together.
 */
import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PROTECTED_PRODUCTIONS } from '../src/core/delivery.js';
import { resolveMotionMode } from '../src/engines/motion/modes.js';
import { resolveDeformationMode } from '../src/engines/deformation/modes.js';
import { resolveDetailMode } from '../src/engines/character-detail/modes.js';
import { resolveGarmentMode } from '../src/engines/physics/garment/modes.js';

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
