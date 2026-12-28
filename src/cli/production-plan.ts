/**
 * The production plan of a project (src/pipeline/production-plan.ts, docs/production/SCENES_AND_SHOTS.md): its derived
 * scenes and sequences and, per shot, every item a shot defines with the value and where it comes from.
 *
 *   npx tsx src/cli/production-plan.ts <id> [--quality draft|preview|high|final] [--shot S01,S02] [--json]
 *
 * Reads only: it renders nothing and writes nothing, so it works on every project, the protected ARCHIVE films
 * included. The quality defaults to `final`, as `fae produce` does; the Cycles switch is the one a run in this session
 * would see (config/render.json, FAE_CYCLES=1). `--json` prints the whole plan (every value with its source); without
 * it, a summary. Exit 1 when the plan cannot be made (an unknown project, quality or shot, a value that does not
 * resolve), with the reason.
 */
import { parseArgs } from './args.js';
import { qualityOpt } from './command.js';
import { cyclesEnabled } from '../core/config.js';
import { loadSpec } from '../pipeline/production.js';
import { planJson, planShots, productionPlan, type Planned, type ProductionPlan, type ShotPlan } from '../pipeline/production-plan.js';

const show = (p: Planned<unknown>) => (p.value === null ? `— (${p.reason})` : String(p.value));
const size = (p: Planned<[number, number]>) => `${p.value[0]}x${p.value[1]}`;

function shotLines(s: ShotPlan): string[] {
  const cam = s.camera.value;
  const grammar = cam.lensGrammar.value;
  const fl = cam.belowFloor.value;
  const untested = fl?.untested.length ? ` (not tested: ${fl.untested.join('; ')})` : '';
  const below = fl?.points
    .filter((p) => p.point[1] < p.floor)
    .map((p) => `${p.at} (${p.surface})`)
    .join(', ');
  const floor = fl === null ? `floor not tested (${cam.belowFloor.reason})` : fl.below ? `BELOW THE FLOOR at ${below}${untested}` : `above the floor${untested}`;
  const r = s.renderer.value;
  const backend = r.asked.value === r.eligible.value ? r.eligible.value : `${r.eligible.value} (asked ${r.asked.value}: ${r.eligible.note})`;
  const f = s.frameRange.value;
  const chars = s.characters.value.map((c) => `${c.cast} (${c.framing.value})`).join(', ') || 'none';
  const v = s.validation.value;
  return [
    `  ${s.id.value}  scene ${s.scene.value} · sequence ${s.sequence.value ?? '—'} · frames ${f.startFrame}+${f.frames} (rendered ${f.renderFrames}) · ${s.fps.value} fps · render ${size(s.resolution.value.render)} → delivery ${size(s.resolution.value.delivery)}`,
    `       camera ${cam.rig.value.type} ${cam.size.value} ${cam.lens.value}mm (grammar ${grammar.range[0]}–${grammar.range[1]}${grammar.within ? '' : ', OUTSIDE'}) · ${floor} · profile ${cam.profile.value ?? '—'}`,
    `       lighting ${s.lighting.value.preset} ×${s.lighting.value.exposure} ${s.lighting.value.intent.value} · look ${s.lighting.value.look.value ? Object.values(s.lighting.value.look.value).join(' ') : '—'}`,
    `       characters ${chars} · backend ${backend}`,
    `       output ${s.output.value.shot.value} · frames ${show(s.output.value.frames)}`,
    `       checks: ${v.shotQc.value.length} shot QC, ${v.backend.value.join(' ')}; declared ${v.declared.value?.length ?? 0}`,
  ];
}

function summary(plan: ProductionPlan, shots: ShotPlan[]): string {
  const b = plan.backends.value;
  return [
    `Production plan ${plan.project} · quality ${plan.quality.value.tier} ${plan.quality.value.version} · spec ${plan.specHash} · plan ${plan.planKey}`,
    `backends: default ${b.default}, Cycles ${b.cyclesEnabled ? 'on' : 'off'} · film <output>/${plan.project}/${plan.output.value.film.value}`,
    'scenes:',
    ...plan.scenes.map(
      (s) =>
        `  ${s.id}  ${s.environment.template}@${s.environment.version} · shots ${s.shots.join(' ')} · cast ${s.cast.join(' ') || '—'} · key ${s.sceneKey} · simulation ${s.simulation.required ? 'required' : `not required (${s.simulation.reason})`}`,
    ),
    `sequences: ${plan.sequences.map((q) => `${q.id} (${q.scene})`).join(', ') || 'none'}`,
    'shots:',
    ...shots.flatMap(shotLines),
    '--json prints every value with its source.',
  ].join('\n');
}

function main(argv: string[]): number {
  const args = parseArgs(['production-plan', ...argv]);
  const id = args.positional[0];
  if (!id || args.positional.length > 1) {
    process.stderr.write('usage: npx tsx src/cli/production-plan.ts <id> [--quality draft|preview|high|final] [--shot S01,S02] [--json]\n');
    return 1;
  }
  const plan = productionPlan(loadSpec(id), { quality: qualityOpt(args), cyclesEnabled: cyclesEnabled() });
  const only = args.options.get('shot')?.split(',').filter(Boolean);
  const shots = only ? planShots(plan, only) : plan.shots;
  if (args.flags.has('json')) process.stdout.write(only ? JSON.stringify({ ...plan, shots }, null, 2) + '\n' : planJson(plan));
  else process.stdout.write(summary(plan, shots) + '\n');
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  process.stderr.write(`${(e as Error).message}\n`);
  process.exitCode = 1;
}
