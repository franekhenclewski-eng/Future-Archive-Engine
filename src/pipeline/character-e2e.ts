/**
 * Character end-to-end run (internal Stage 2 Part III, global stage 3; docs/character-system/END_TO_END_VALIDATION.md).
 *
 * Takes one run configuration (config/characters/e2e/runs/*.json: a character spec, an appearance request, the grips
 * and postures the character must manage) through every stage that exists, in order, and records what each step
 * measured:
 *
 *    1 spec            parse, resolve, fingerprints
 *    2 generation      body provider in Blender (role generation)
 *    3 anatomy         C1 proportions, C4 mesh integrity, C10 pose compatibility
 *    4 head/hands/feet measured head, hands, fingers, feet
 *    5 appearance      hair, skin, eyes
 *    6 clothing        garment layers fitted and checked in six poses
 *    7 equipment       spec equipment on sockets; sockets measured on the outer surface
 *    8 grasp           each grip solved with the generated hands
 *    9 identity        fingerprints; for a variant: classification and body drift against the base
 *   10 posture         static posture checks (seat, ceiling, habitual)
 *   11 readiness       topology, UV, skinning of the dressed character
 *   12 Blender         the visual benchmark views in Cycles
 *   13 Three.js        the exchange probe (GLB in Three.js)
 *   14 benchmark       contact sheet; regression against a reference run when one is given
 *
 * Every step is run even when an earlier one fails, so one report shows all problems. A step's status is `pass`,
 * `fail`, `limitation` (what is measured passes; a part of the step is not implemented) or `review` (needs a person:
 * visual quality, C11/C15). Nothing here changes a threshold, a spec or an accepted reference. Opt-in tool; not part
 * of production. One Blender process at a time.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { characterSystem as cs } from '../engines/character/index.js';
import { generateBody, generationDir, type GenerationReport } from './body-generation.js';
import { dressBody, validateAppearanceAssets, type AppearanceReport } from './appearance.js';
import { runExchange } from './exchange.js';
import { runVisualBenchmark, type VisualBenchmarkReport } from './visual-benchmark.js';
import { runGraspRender } from './grasp-render.js';
import { paths } from '../core/paths.js';
import type { Logger } from '../core/logger.js';

export const E2E_SCHEMA = '0.1.0';

export const E2ERun = z
  .object({
    schema: z.literal(E2E_SCHEMA),
    id: z.string().regex(/^[a-z0-9-]+$/),
    purpose: z.string(),
    spec: z.string(),
    /** for a variant: the base spec (the variant names it in identity.variantOf) */
    base: z.string().optional(),
    provider: z.string().optional(),
    appearance: z.object({ id: z.string(), items: z.array(z.string()).min(1) }).passthrough(),
    grips: z.array(z.object({ object: z.string(), intent: z.string() })).default([]),
    posture: z.object({ seatHeight: z.number().optional(), ceiling: z.number().optional() }).default({}),
    benchmark: z.object({ quick: z.boolean().optional(), reference: z.string().optional() }).default({}),
    /** run the exchange (Three.js) probe; default true */
    exchange: z.boolean().default(true),
  })
  .strict();
export type E2ERun = z.infer<typeof E2ERun>;

export type StepStatus = 'pass' | 'fail' | 'limitation' | 'review';

export interface E2EStep {
  n: number;
  step: string;
  status: StepStatus;
  evidence: string[];
  seconds: number;
}

export interface E2EReport {
  schema: typeof E2E_SCHEMA;
  run: E2ERun;
  started: string;
  seconds: number;
  character: { id: string; version: string; schema: string; seed: number; generator: string; fingerprints: cs.Fingerprints };
  body?: { dir: string; provider: GenerationReport['provider']; blender: string; requestHash: string; geometryHash: string; cached: boolean };
  appearance?: { dir: string; fingerprint: string; pass: boolean; cached: boolean };
  sources: Array<{ what: string; source: string; licence: string; sha256?: string }>;
  steps: E2EStep[];
  gate?: ReturnType<typeof cs.characterGate>;
  benchmark?: { sheet: string; shots: number; seconds: number };
  verdict: 'pass' | 'pass-with-limitations' | 'fail';
}

/** The run's verdict from its steps (pure). `review` steps do not fail a run: they are a person's call. */
export function e2eVerdict(steps: Pick<E2EStep, 'status'>[]): E2EReport['verdict'] {
  if (steps.some((s) => s.status === 'fail')) return 'fail';
  return steps.some((s) => s.status === 'limitation' || s.status === 'review') ? 'pass-with-limitations' : 'pass';
}

/**
 * Clothing checks split by what fails (pure). Failures in the fitted state (bind pose, layer resolve, scalp, body
 * unchanged) are errors of the fit. Failures only in skinned poses are the documented linear-blend-skinning limit
 * (ANATOMICAL_DIVERSITY.md "Clothing"); they stay failures in the appearance report, and are listed here by name.
 */
export function clothingStatus(checks: Array<{ id: string; pass: boolean }>): { status: StepStatus; fitted: string[]; skinned: string[] } {
  const failed = checks.filter((c) => !c.pass).map((c) => c.id);
  // every skinned pose (appearance 0.4.0 adds `present`, P0); `bind` is the fitted state
  const posed = (id: string) => /\.(stand|walk|sit|reach|overhead|present)(\.|$)/.test(id);
  const fitted = failed.filter((id) => !posed(id));
  const skinned = failed.filter(posed);
  return { status: fitted.length ? 'fail' : skinned.length ? 'limitation' : 'pass', fitted, skinned };
}

const rel = (f: string) => path.relative(paths.root, path.resolve(f));
const readJson = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8'));

export function loadE2ERun(file: string): E2ERun {
  return E2ERun.parse(readJson(file));
}

/**
 * The run's appearance request with the character spec's hair colour (internal Stage 2 Part IV): the spec is the source of truth for
 * the colour; the run chooses the hair item (its style), and an explicit `colours.hair` in the run wins.
 */
export function e2eAppearance(a: cs.appearance.AppearanceSpec, spec: Pick<cs.CharacterSpec, 'head'>): cs.appearance.AppearanceSpec {
  const hasHair = a.items.some((id) => cs.appearance.APPEARANCE_CATALOG.find((c) => c.id === id)?.kind === 'hair');
  if (!hasHair || !spec.head.hair || a.colours?.hair) return a;
  return { ...a, colours: { ...a.colours, hair: spec.head.hair.color } };
}

export async function runCharacterE2E(file: string, opts: { outDir?: string; reference?: string; log?: Logger; env?: NodeJS.ProcessEnv; index?: string } = {}): Promise<E2EReport> {
  const t0 = Date.now();
  const loaded = loadE2ERun(file);
  // an earlier run to compare the renders with (read only: the benchmark refuses to write into it)
  const run: E2ERun = opts.reference ? { ...loaded, benchmark: { ...loaded.benchmark, reference: opts.reference } } : loaded;
  const out = path.resolve(opts.outDir ?? path.join(paths.output, '_characters', 'e2e', run.id));
  fs.mkdirSync(out, { recursive: true });
  const steps: E2EStep[] = [];
  const sources: E2EReport['sources'] = [];
  const log = opts.log;

  // 1 spec ------------------------------------------------------------------------------------------------------------
  let ts = Date.now();
  const specInput = readJson(run.spec);
  const spec = cs.parseCharacterSpec(specInput);
  const a = cs.resolve(spec);
  const specErrors = a.issues.filter((i) => i.severity === 'error');
  const step = (n: number, name: string, status: StepStatus, evidence: string[]) => {
    steps.push({ n, step: name, status, evidence, seconds: Math.round((Date.now() - ts) / 100) / 10 });
    log?.info(`${String(n).padStart(2)} ${name}: ${status}`);
    ts = Date.now();
  };
  step(1, 'spec', specErrors.length ? 'fail' : 'pass', [
    `${spec.identity.id}@${spec.identity.version}, schema ${spec.schema}, seed ${spec.generation.seed}, generator ${spec.generation.generator}`,
    `identity ${a.fingerprints.identity}, appearance ${a.fingerprints.appearance}`,
    ...specErrors.map((i) => `[${i.area}] ${i.message}`),
  ]);
  const report: E2EReport = {
    schema: E2E_SCHEMA,
    run,
    started: new Date(t0).toISOString(),
    seconds: 0,
    character: { id: spec.identity.id, version: spec.identity.version, schema: spec.schema, seed: spec.generation.seed, generator: spec.generation.generator, fingerprints: a.fingerprints },
    sources,
    steps,
    verdict: 'fail',
  };

  // 2 generation ------------------------------------------------------------------------------------------------------
  const g = await generateBody(specInput, { specFile: run.spec, views: true, log, env: opts.env, provider: run.provider, index: opts.index });
  const bodyDir = generationDir(run.provider && run.provider !== cs.DEFAULT_PROVIDER ? `${g.id}@${run.provider}` : g.id, g.request.requestHash!);
  report.body = { dir: rel(bodyDir), provider: g.provider, blender: g.blender.used, requestHash: g.request.requestHash!, geometryHash: g.result.geometryHash, cached: g.cached };
  sources.push({ what: 'body', source: `${g.provider.id}@${g.provider.version} (MakeHuman base mesh and targets)`, licence: g.provider.licence });
  step(2, 'procedural generation', 'pass', [
    `${g.provider.id}@${g.provider.version} in Blender ${g.blender.used}; request ${g.request.requestHash}; geometry ${g.result.geometryHash}${g.cached ? ' (cached result)' : ''}; ${Math.round(g.wallMs / 1000)} s`,
    ...g.warnings.map((w) => `warning: ${w}`),
  ]);

  // 3 anatomy ---------------------------------------------------------------------------------------------------------
  const verdicts = [
    ['C1', g.c1],
    ['C4', g.c4],
    ['C10', g.c10],
  ] as const;
  const anatomyFail = verdicts.some(([, v]) => v && !v.pass);
  step(3, 'anatomy validation', anatomyFail ? 'fail' : 'pass', [
    ...verdicts.map(([id, v]) => (v ? `${id} ${v.pass ? 'PASS' : 'FAIL'} (${v.checks.filter((c) => c.pass).length}/${v.checks.length} checks)` : `${id} not measured`)),
    ...verdicts.flatMap(([id, v]) => (v?.checks ?? []).filter((c) => !c.pass).map((c) => `${id} ${c.id}: measured ${c.measured} (limit ${c.limit})`)),
  ]);

  // 4 head, face, hands, feet -----------------------------------------------------------------------------------------
  const m = g.result.measurements as unknown as Record<string, unknown> & cs.grasp.HandMeasurements & Record<string, number>;
  const hands = { L: cs.grasp.handFromMeasurements(m, 'L'), R: cs.grasp.handFromMeasurements(m, 'R') };
  const regional = g.c1.checks.filter((c) => /head|hand|finger|foot|eye|palm/i.test(c.id));
  step(4, 'head, face, hands, feet', regional.every((c) => c.pass) ? 'pass' : 'fail', [
    `head ${m.headHeight} m high, ${m.headWidth} m wide, ${m.headDepth} m deep; eye height ${m.eyeHeight} m`,
    `hand (middle finger) ${m.handMiddle} m; palm width L ${m.palmWidth.L} R ${m.palmWidth.R} m; hand fingerprints L ${cs.grasp.handFingerprint(hands.L)} R ${cs.grasp.handFingerprint(hands.R)}`,
    `foot ${m.footLength} m`,
    `C1 regional checks ${regional.filter((c) => c.pass).length}/${regional.length}`,
    ...regional.filter((c) => !c.pass).map((c) => `FAIL ${c.id}: ${c.measured} (limit ${c.limit})`),
  ]);

  // 5–7 appearance, clothing, equipment ------------------------------------------------------------------------------
  let app: AppearanceReport | undefined;
  try {
    app = await dressBody(e2eAppearance(run.appearance as unknown as cs.appearance.AppearanceSpec, spec), bodyDir, { log, env: opts.env, index: opts.index });
  } catch (e) {
    for (const [n, name] of [
      [5, 'hair and appearance'],
      [6, 'clothing layers'],
      [7, 'equipment and attachment'],
    ] as const)
      step(n, name, 'fail', [`appearance stage failed: ${e instanceof Error ? e.message : String(e)}`]);
  }
  let dressed: string | undefined;
  if (app) {
    const appDir = path.join(bodyDir, 'appearance', `${app.id}-${app.request.requestHash}`);
    dressed = ['dressed.blend', 'dressed.glb'].map((f) => path.join(appDir, f)).find((f) => fs.existsSync(f));
    report.appearance = { dir: rel(appDir), fingerprint: app.fingerprint, pass: app.pass, cached: app.cached };
    for (const p of app.assets.provenance) for (const f of p.files) sources.push({ what: p.item, source: `MakeHuman system assets: ${f.path}`, licence: p.licence ?? 'unknown', sha256: f.sha256 });
    const items = app.result.items;
    const hair = Object.entries(items).filter(([, v]) => v.kind === 'hair');
    const hairChecks = app.checks.filter((c) => hair.some(([id]) => c.id.startsWith(`${id}.`)));
    step(5, 'hair and appearance', hairChecks.every((c) => c.pass) ? 'limitation' : 'fail', [
      ...hair.map(([id, v]) => `${id}: scalp coverage ${v.scalpCoverage ?? '-'}; clipping ${v.clippingVertices ?? 0} vertices`),
      `skin ${String((run.appearance as Record<string, unknown>).skin ?? 'default')}, eyes ${String((run.appearance as Record<string, unknown>).eyes ?? 'default')}`,
      ...(spec.head.hair
        ? [
            app.request.items.some((i) => i.kind === 'hair' && i.tint)
              ? `spec hair ${spec.head.hair.style} ${spec.head.hair.color}: colour applied to the hair item and the brows (luminance recolour, appearance ${app.request.version}); the style is the run's item`
              : `spec hair ${spec.head.hair.style} ${spec.head.hair.color}: the colour is not applied (no hair item)`,
          ]
        : []),
      `hair checks ${hairChecks.filter((c) => c.pass).length}/${hairChecks.length}`,
      'limitation: glTF has no subsurface: Three.js draws skin and teeth without it; hair cards are alpha-tested there (THREEJS_APPEARANCE.md); the iris texture reads red-brown in both renderers (asset, owner decision)',
    ]);
    const clothing = app.checks.filter((c) => !hairChecks.includes(c) && !c.id.startsWith('equipment.'));
    const cl = clothingStatus(clothing);
    const garments = Object.entries(items).filter(([, v]) => v.kind !== 'hair');
    step(6, 'clothing layers', cl.status, [
      ...garments.map(
        ([id, v]) =>
          `${id} (${v.kind}, layer ${v.layer}): ${v.vertices} vertices; layer resolve moved ${v.layerResolve.moved} (max ${v.layerResolve.maxMoveMm} mm), inside after ${v.layerResolve.after.inside}`,
      ),
      `checks ${clothing.filter((c) => c.pass).length}/${clothing.length} pass`,
      ...cl.fitted.map((id) => `FAIL (fitted state) ${id}`),
      ...(cl.skinned.length ? [`skinned-pose failures (linear blend skinning of garment and skin; Stage III, global stage 4): ${cl.skinned.join(', ')}`] : []),
    ]);
    const sockets = Object.entries(app.result.sockets);
    const eqChecks = app.checks.filter((c) => c.id.startsWith('equipment.'));
    const eq = Object.entries(app.result.equipment ?? {});
    const posedHits = eq.flatMap(([id, e]) =>
      Object.entries(e.poses ?? {})
        .filter(([p, v]) => p !== 'bind' && Object.keys(v.penetrating).length)
        .map(
          ([p, v]) =>
            `${id} ${p}: ${Object.entries(v.penetrating)
              .map(([l, x]) => `${x.vertices} vertices in ${l} (max ${x.maxDepthMm} mm)`)
              .join(', ')}`,
        ),
    );
    const eqStatus: StepStatus = !sockets.every(([, s]) => s) || eqChecks.some((c) => !c.pass) ? 'fail' : !eq.length || posedHits.length ? 'limitation' : 'pass';
    step(7, 'equipment and attachment', eqStatus, [
      `spec equipment: ${
        a.items
          .filter((i) => i.socket)
          .map((i) => `${i.ref}→${i.socket}`)
          .join(', ') || 'none'
      }`,
      ...sockets.map(([id, s]) => (s ? `socket ${id}: on ${s.surface}, ${s.depthFromBoneMm} mm from ${s.bone}` : `socket ${id}: NOT FOUND`)),
      ...eq.map(([id, e]) =>
        e.error
          ? `equipment ${id}: ERROR ${e.error}`
          : e.shape === 'helmet'
            ? `equipment ${id}: helmet ${e.preset} + visor ${e.visorPreset}, radii ${e.radiiMm?.join(' × ')} mm, least room over head and hair ${e.minClearanceMm} mm, visor ${e.visorToFaceMm} mm from the face`
            : `equipment ${id}: ${e.shape} ${e.sizeMm?.join(' × ')} mm ${e.preset} on ${e.socket} (${e.surface}), lifted ${e.liftMm} mm to clear the surface under its base`,
      ),
      ...eqChecks.map((c) => `${c.pass ? '' : 'FAIL '}${c.id}: ${c.measured} (${c.limit})`),
      ...(eq.length
        ? posedHits.length
          ? [...posedHits.map((h) => `posed penetration (rigid part on a skinned surface; Stage III): ${h}`)]
          : ['no equipment vertex inside the skin or a garment in any checked pose']
        : ['limitation: no equipment in this run; the sockets are measured on whatever the character wears']),
      'equipment is procedural stand-in geometry (box, cylinder, helmet shell and visor) on the rig: not a production design',
    ]);
  }

  // 8 grasp -----------------------------------------------------------------------------------------------------------
  const grips = run.grips.map((gr) => {
    try {
      return cs.grasp.solveGrasp(cs.interaction.interactionObject(gr.object), gr.intent, { hands, body: { shoulderHalfWidth: m.shoulderHalfWidth, reach: m.reach } });
    } catch (e) {
      return { object: gr.object, intent: gr.intent, verdict: 'error', error: e instanceof Error ? e.message : String(e) } as const;
    }
  });
  // the solved holds drawn in both renderers with this character's hands (static holds: GRASP_VISUALIZATION.md)
  let drawn: string[] = [];
  if (run.grips.length) {
    try {
      const gr = await runGraspRender({ outDir: path.join(out, 'grasp'), hands, body: { shoulderHalfWidth: m.shoulderHalfWidth, reach: m.reach }, cases: run.grips, samples: 32, log });
      drawn = gr.scenes.map(
        (s) =>
          `drawn ${s.name}: Cycles and Three.js, silhouette IoU ${s.views.map((v) => v.iou).join(' / ')}; contacts ${s.contacts.filter((c) => c.state === 'touching').length} touching, ${s.contacts.filter((c) => c.state === 'penetrating').length} penetrating, ${s.contacts.filter((c) => c.state === 'missing').length} missing`,
      );
    } catch (e) {
      drawn = [`grasp drawing failed: ${e instanceof Error ? e.message : String(e)}`];
    }
  }
  step(8, 'grasp', grips.every((s) => s.verdict === 'plausible') ? 'limitation' : 'fail', [
    ...grips.map((s) =>
      'error' in s
        ? `${s.object} ${s.intent}: ERROR ${s.error}`
        : `${s.object} ${s.intent}: ${s.verdict}, ${s.plan.hands.map((h) => `${h.side}:${h.affordance}:${h.strategy}`).join(' + ') || 'no plan'}${
            s.verdict === 'plausible'
              ? ''
              : `; ${s.rejected
                  .flatMap((r) => r.reasons)
                  .slice(0, 3)
                  .join('; ')}`
          }`,
    ),
    ...(drawn.length ? drawn : ['solved grips are measured on the generated hands; not drawn in this run']),
    'limitation: static holds as primitives (hand bones as capsules, the object as its affordance shapes); no reach, approach or release, and the posed character mesh does not hold the object (Stage III)',
  ]);

  // 9 identity and variant --------------------------------------------------------------------------------------------
  const idEvidence = [`identity ${a.fingerprints.identity}`, `appearance ${a.fingerprints.appearance}`, ...Object.entries(a.fingerprints.layers).map(([k, v]) => `${k} ${v}`)];
  let idStatus: StepStatus = 'pass';
  if (run.base) {
    const baseInput = readJson(run.base);
    const vr = cs.variantReport(cs.parseCharacterSpec(baseInput), spec);
    idEvidence.push(`variant of ${vr.base}: ${vr.ok ? 'valid' : 'NOT a variant'}; variant fingerprint ${vr.variantFingerprint}; changed layers ${vr.changedLayers.join(', ')}`);
    idEvidence.push(...vr.changes.filter((c) => c.class !== 'variant').map((c) => `${c.class} ${c.path}: ${c.reason}`));
    const baseBody = await generateBody(baseInput, { specFile: run.base, views: false, log, env: opts.env, provider: run.provider });
    const drift = cs.generationDrift(
      { geometryHash: baseBody.result.geometryHash, proxyHash: baseBody.result.proxyHash as string | undefined },
      { geometryHash: g.result.geometryHash, proxyHash: g.result.proxyHash as string | undefined },
    );
    idEvidence.push(drift.length ? `body drift against the base: ${drift.join('; ')}` : `body geometry and head proxies identical to the base (${g.result.geometryHash})`);
    if (!vr.ok || drift.length) idStatus = 'fail';
  }
  step(9, 'identity and variant', idStatus, idEvidence);

  // 10 static posture -------------------------------------------------------------------------------------------------
  const pc = cs.posture.postureChecks(a.body.proportions, { ...run.posture, habitual: cs.habitualPosture(spec) });
  step(10, 'static posture', pc.some((c) => c.severity === 'error') ? 'fail' : 'limitation', [
    ...pc.map((c) => `${c.severity === 'error' ? 'ERROR ' : ''}${c.posture}: ${c.message}`),
    `C10 poses: ${g.c10 ? `${g.c10.checks.filter((c) => c.pass).length}/${g.c10.checks.length} checks` : 'not measured'}; stand, sit and overhead rendered in step 12`,
    'limitation: the habitual posture offsets are specified and checked, not drawn',
  ]);

  // 11–12, 14 readiness, Blender rendering, visual benchmark ---------------------------------------------------------
  let bench: VisualBenchmarkReport | undefined;
  const model = dressed ?? path.join(bodyDir, 'body.blend');
  try {
    bench = await runVisualBenchmark(model, {
      outDir: path.join(out, 'benchmark'),
      quick: run.benchmark.quick,
      reference: run.benchmark.reference,
      title: `${run.id}  ${spec.identity.id}@${spec.identity.version}  seed ${spec.generation.seed}  ${rel(model)}`,
      log,
    });
  } catch (e) {
    step(11, 'topology, UV, deformation readiness', 'fail', [`benchmark failed: ${e instanceof Error ? e.message : String(e)}`]);
    step(12, 'Blender rendering', 'fail', ['benchmark failed']);
  }
  if (bench) {
    const areas = Object.entries(bench.readiness);
    step(11, 'topology, UV, deformation readiness', areas.some(([, v]) => v.status === 'NOT READY') ? 'fail' : areas.some(([, v]) => v.status !== 'READY') ? 'limitation' : 'pass', [
      `model ${rel(model)}`,
      ...areas.map(([k, v]) => `${k}: ${v.status}`),
      ...areas.flatMap(([, v]) => v.findings.filter((f) => f.severity !== 'info').map((f) => `${f.severity} ${f.object}: ${f.message}`)),
    ]);
    report.benchmark = { sheet: bench.sheet, shots: bench.shots.length, seconds: bench.seconds };
    step(12, 'Blender rendering', 'pass', [
      `${bench.shots.length} Cycles views in Blender ${bench.blender} (${bench.seconds} s), benchmark ${bench.benchmark}${bench.quick ? ' quick' : ''}`,
      `sheet ${bench.sheet}`,
    ]);
  }

  // 13 Three.js -------------------------------------------------------------------------------------------------------
  if (run.exchange) {
    try {
      const ex = await runExchange(bodyDir, { outDir: path.join(out, 'exchange'), log });
      const three = ex.verdicts.filter((v) => /three/i.test(v.subject));
      const bad = three.filter((v) => v.status === 'INCOMPATIBLE' || v.status === 'NOT VERIFIED');
      step(13, 'Three.js', bad.length || !three.length ? 'fail' : three.some((v) => v.status !== 'VERIFIED') ? 'limitation' : 'pass', [
        ...three.map((v) => `${v.aspect}: ${v.status} (${v.evidence})`),
        'the probe loads the generated body GLB; the dressed GLB is not drawn by the production Three.js runtime',
      ]);
    } catch (e) {
      step(13, 'Three.js', 'fail', [`exchange failed: ${e instanceof Error ? e.message : String(e)}`]);
    }
  } else step(13, 'Three.js', 'limitation', ['not run for this configuration (exchange: false)']);

  if (bench) {
    const cmp = bench.reference?.comparisons;
    step(14, 'visual benchmark', 'review', [
      `sheet ${bench.sheet}`,
      cmp ? `against ${bench.reference!.dir}: ${cmp.filter((c) => c.verdict === 'unchanged').length}/${cmp.length} unchanged` : 'no reference run: first run',
      'visual quality (C11, C15) is judged by a person; not accepted',
    ]);
  } else step(14, 'visual benchmark', 'fail', ['no benchmark run']);

  // C1–C15 ------------------------------------------------------------------------------------------------------------
  report.gate = cs.characterGate(a, {
    generated: g.c4 ? { geometryHash: g.result.geometryHash, c1: g.c1, c4: g.c4, ...(g.c10 ? { c10: g.c10 } : {}), ...(app ? { clothing: { checks: app.checks } } : {}) } : undefined,
    grips: {
      cases: grips.map((s) => ({
        id: `${s.object} ${s.intent}`,
        plausible: !('error' in s) && s.verdict === 'plausible',
        ...('error' in s
          ? { reason: s.error }
          : s.verdict === 'plausible'
            ? {}
            : {
                reason: s.rejected
                  .flatMap((r) => r.reasons)
                  .slice(0, 2)
                  .join('; '),
              }),
      })),
      evidence: drawn,
    },
  });
  steps.sort((x, y) => x.n - y.n);
  report.verdict = e2eVerdict(steps);
  report.seconds = Math.round((Date.now() - t0) / 1000);
  fs.writeFileSync(path.join(out, 'e2e-report.json'), JSON.stringify(report, null, 1));
  return report;
}

export interface FailureCase {
  case: string;
  expected: RegExp;
  error: string;
  clear: boolean;
}

/**
 * The controlled failures (§14): each must stop before any Blender work with an error that names the cause. Returns
 * what each produced; `clear` is whether the message names the expected cause.
 */
export async function e2eFailureCases(specFile: string): Promise<FailureCase[]> {
  const input = readJson(specFile);
  const out: FailureCase[] = [];
  const attempt = async (name: string, expected: RegExp, fn: () => unknown | Promise<unknown>) => {
    let error = '';
    try {
      await fn();
      error = '(no error)';
    } catch (e) {
      error = e instanceof z.ZodError ? e.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') : e instanceof Error ? e.message : String(e);
    }
    out.push({ case: name, expected, error, clear: expected.test(error) });
  };
  await attempt('invalid spec: stature 2.4 m', /height|2\.1|too_big|less than or equal/i, () => cs.parseCharacterSpec({ ...input, body: { ...input.body, height: 2.4 } }));
  await attempt('invalid spec: missing seed', /generation|seed|required/i, () => cs.parseCharacterSpec({ ...input, generation: { generator: input.generation.generator } }));
  await attempt('unavailable provider', /unknown body provider/, () => generateBody(input, { specFile, views: false, provider: 'unreal-metahuman' }));
  await attempt('missing dependency: Blender', /FAE_BLENDER\): does not exist/, () => generateBody(input, { specFile, views: false, env: { ...process.env, FAE_BLENDER: '/nonexistent/blender' } }));
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-no-assets-'));
  fs.writeFileSync(path.join(empty, 'base.obj'), '');
  const body = { id: 'probe', generatorVersion: '0', geometryHash: '0', request: {}, factors: {} } as unknown as cs.appearance.BodyRef;
  await attempt('missing dependency: garment assets', /missing \(scripts\/fetch-makehuman\.sh --appearance\)/, () => {
    const v = validateAppearanceAssets(cs.appearance.appearanceRequest({ id: 'probe', items: ['male_casualsuit02'] }, body), empty);
    const err = v.findings.filter((f) => f.severity === 'error');
    if (err.length) throw new Error(err.map((f) => `${f.file}: ${f.message}`).join('; '));
  });
  fs.rmSync(empty, { recursive: true, force: true });
  // the request dressBody builds first: an incompatible list never reaches asset reading or Blender
  await attempt('incompatible asset: two pairs of shoes', /more than one pair of shoes/, () => cs.appearance.appearanceRequest({ id: 'probe', items: ['shoes01', 'shoes02'] }, body));
  await attempt('incompatible asset: two garments on one layer', /two garments on layer mid/, () =>
    cs.appearance.appearanceRequest({ id: 'probe', items: ['male_casualsuit02', 'female_casualsuit01'] }, body),
  );
  await attempt('incompatible asset: not in the catalogue', /unknown item downloaded_jacket/, () => cs.appearance.appearanceRequest({ id: 'probe', items: ['downloaded_jacket'] }, body));
  await attempt('incompatible object for the hand', /infeasible|outside|penetrat/, () => {
    const s = cs.grasp.solveGrasp(cs.interaction.interactionObject('rock-sample'), 'hold', { hands: { R: cs.grasp.referenceHand('R', 0.131), L: cs.grasp.referenceHand('L', 0.131) } });
    if (s.verdict !== 'plausible') throw new Error(`${s.verdict}: ${s.rejected.flatMap((r) => r.reasons).join('; ')}`);
  });
  return out;
}
