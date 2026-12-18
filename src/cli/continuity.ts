/**
 * Continuity across shots of a project (src/pipeline/continuity.ts, docs/production/CONTINUITY.md).
 *
 *   npx tsx src/cli/continuity.ts <id> [--json] [--resolve]
 *
 * Without `--resolve` it reads the spec only (no Chromium, nothing written): the facts per shot, every change between
 * shots with both values and whether a person should look at it, and the `continuity` check over the spec. With
 * `--resolve` it also loads each shot in the Three.js runtime at draft quality (Chromium; no frame is rendered): the
 * identity each cast member is drawn with, the set the runtime exports for every shot of a scene with two or more
 * shots (and once more for the first of them, the environment invariant), each cast member's root on the first and last
 * frame, and the camera of every drawn frame (camera continuity, report-only). It then writes `<output>/<id>/qc/continuity.json` (CONTINUITY_SCHEMA) and prints the check over the
 * resolved data. `--json` prints the facts (or, with `--resolve`, the whole file) instead of the summary.
 *
 * Exit 0 when the check passes, 1 when it fails (an invariant is violated) or the facts cannot be made (an unknown
 * project, a spec the production plan refuses). Review items never change the exit code.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from './args.js';
import { Logger } from '../core/logger.js';
import { outDir } from '../core/paths.js';
import { writeFileAtomic } from '../core/atomic-write.js';
import { loadSpec } from '../pipeline/production.js';
import { productionPlan } from '../pipeline/production-plan.js';
import {
  CONTINUITY_FILE,
  CONTINUITY_SCHEMA,
  continuityCheck,
  continuityFacts,
  resolvedContinuity,
  resolveShots,
  type ContinuityChange,
  type ContinuityFacts,
  type ResolvedContinuity,
  type ResolvedShot,
} from '../pipeline/continuity.js';
import type { CheckResult } from '../engines/qc/index.js';

const USAGE = 'usage: npx tsx src/cli/continuity.ts <id> [--json] [--resolve]\n';

const show = (v: string | number | null) => (v === null ? '—' : String(v));

function changeLine(c: ContinuityChange): string {
  const who = [c.cast, c.control].filter(Boolean).join(' ');
  return `  ${c.shot} ← ${c.previousShot}  ${c.kind}${who ? ` ${who}` : ''}: ${show(c.from)} → ${show(c.to)}${c.review ? '  REVIEW' : ''}${c.within ? `  [${c.within}]` : ''}${c.note ? `  (${c.note})` : ''}`;
}

function factsSummary(f: ContinuityFacts): string[] {
  return [
    `Continuity ${f.project} · spec ${f.specHash}`,
    `scenes: ${f.scenes.map((s) => `${s.id} (${s.shots.join(' ')})`).join(' · ')}`,
    `sequences: ${f.sequences.map((q) => `${q.id} (${q.scene})`).join(', ') || 'none'}`,
    `identities: ${
      Object.entries(f.identities)
        .map(([c, h]) => `${c} ${h.join(' ≠ ')}`)
        .join(', ') || 'no cast'
    }`,
    `changes: ${f.counts.changes}, for review: ${f.counts.review}`,
    ...f.changes.map(changeLine),
  ];
}

function resolvedSummary(shots: ResolvedShot[], r: ResolvedContinuity): string[] {
  const out = ['resolved (Three.js runtime, draft):'];
  for (const s of shots) {
    const cam = s.camera;
    const camText = cam
      ? `camera ${cam.frames} frames, ${cam.findings.length} finding(s)${cam.findings.length ? `: ${cam.findings.map((x) => `${x.quantity} ${x.kind} at ${x.frame}`).join(', ')}` : ''}`
      : 'camera not sampled';
    out.push(
      `  ${s.record.shot}  identities ${Object.entries(s.record.identities)
        .map(([c, h]) => `${c} ${h}`)
        .join(
          ', ',
        )} · seed ${s.record.seed ?? '—'} · set ${s.record.setSha256 ?? '—'}${s.record.setSha256Repeat ? ` (again ${s.record.setSha256Repeat})` : ''} · ${camText} · ms load ${s.ms.load}, poses ${s.ms.poses}, camera ${s.ms.camera}, set ${s.ms.set}, repeat ${s.ms.repeat}`,
    );
  }
  for (const i of r.invariants) out.push(`  invariant ${i.id}: ${i.tested} compared, ${i.violations.length} violation(s)${i.untested.length ? `; not tested: ${i.untested.join('; ')}` : ''}`);
  for (const s of r.sets)
    out.push(
      `  set ${s.previousShot}→${s.shot} (${s.scene}): ${s.from.set} → ${s.to.set}, seed ${s.from.seed ?? '—'} → ${s.to.seed ?? '—'}${s.sameSetInputs ? ', same set inputs' : ''}${s.review ? '  REVIEW' : ''}`,
    );
  if (r.unmeasuredSets.length) out.push(`  sets not compared: ${r.unmeasuredSets.join(', ')}`);
  for (const s of r.state) out.push(`  state ${s.previousShot}→${s.shot} ${s.cast}: ${s.distanceM} m, ${s.headingDeg}°${s.review ? '  REVIEW' : ''}`);
  if (r.unmeasured.length) out.push(`  not measured: ${r.unmeasured.join(', ')}`);
  return out;
}

const checkLine = (c: CheckResult) => `check ${c.id}: ${c.status.toUpperCase()} — ${c.detail}`;

async function main(argv: string[]): Promise<number> {
  const args = parseArgs(['continuity', ...argv]);
  const id = args.positional[0];
  const unknown = [...args.flags].filter((f) => !['json', 'resolve'].includes(f));
  if (!id || args.positional.length > 1 || unknown.length || args.options.size) {
    process.stderr.write(USAGE);
    return 1;
  }
  const spec = loadSpec(id);
  // the facts do not depend on the quality or the Cycles switch: plan at draft, Cycles off (no Cycles profile is needed)
  const facts = continuityFacts(spec, productionPlan(spec, { quality: 'draft', cyclesEnabled: false }));
  if (!args.flags.has('resolve')) {
    const check = continuityCheck(facts);
    process.stdout.write(
      args.flags.has('json') ? JSON.stringify(facts, null, 2) + '\n' : [...factsSummary(facts), checkLine(check), '--resolve loads every shot in the runtime (Chromium).'].join('\n') + '\n',
    );
    return check.status === 'fail' ? 1 : 0;
  }
  const { RuntimeSession, ensureRuntimeBuilt } = await import('../engines/render/host/index.js');
  const { QUALITY } = await import('../engines/render/index.js');
  const log = new Logger('continuity');
  const runtime = await ensureRuntimeBuilt(log);
  const t0 = Date.now();
  const session = await RuntimeSession.open(QUALITY.draft, log);
  let shots: ResolvedShot[];
  try {
    shots = await resolveShots(session, spec, facts, { onShot: (shot, ms) => log.info('shot resolved', { shot, ...ms }) });
  } finally {
    await session.close();
  }
  const resolved = resolvedContinuity(
    facts,
    shots.map((s) => s.record),
  );
  const check = continuityCheck(facts, resolved);
  const doc = {
    schema: CONTINUITY_SCHEMA,
    project: spec.id,
    specHash: facts.specHash,
    quality: 'draft',
    runtime,
    resolvedAt: new Date().toISOString(),
    seconds: Math.round((Date.now() - t0) / 100) / 10,
    facts,
    records: shots.map((s) => s.record),
    camera: Object.fromEntries(shots.map((s) => [s.record.shot, s.camera ?? null])),
    timings: Object.fromEntries(shots.map((s) => [s.record.shot, s.ms])),
    resolved,
    check,
  };
  const file = path.join(outDir(spec.id).qc, CONTINUITY_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, JSON.stringify(doc, null, 2) + '\n');
  process.stdout.write(
    args.flags.has('json')
      ? JSON.stringify(doc, null, 2) + '\n'
      : [...factsSummary(facts), ...resolvedSummary(shots, resolved), checkLine(check), `written: ${path.relative(process.cwd(), file)} (${doc.seconds} s)`].join('\n') + '\n',
  );
  return check.status === 'fail' ? 1 : 0;
}

main(process.argv.slice(2)).then(
  (code) => (process.exitCode = code),
  (e) => {
    process.stderr.write(`${(e as Error).message}\n`);
    process.exitCode = 1;
  },
);
