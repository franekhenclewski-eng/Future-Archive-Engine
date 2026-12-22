/**
 * Render-cost benchmark of the Three.js effects (brief §4.5: an effect's visual contribution and its cost): renders the
 * same frames with each rendering setting varied and reports, per variant, the median ms per frame and how far its
 * stills are from the base stills.
 *
 *   npx tsx src/cli/bench-render.ts [final|preview|high|draft] [S01,S02,...] [--project <id>] [--shots S01,S02]
 *                                   [--variants base,ao,...]
 *
 * --project   the spec to render (default archive-001-the-last-signal, as before; scratch copies via FAE_PROJECTS_DIR)
 * --shots     the shots (default S01,S02,S04,S08; also accepted as the second positional argument, as before)
 * --variants  the variants to render (default: all). `base` is the tier with ambient occlusion, depth of field and
 *             environment reflections off; `envMap`, `ao`, `dof` turn one on, `all` all three; `samples=<n>`,
 *             `shadowMapSize=<n>`, `textureSize=<n>` change that knob alone from the base, for each value of
 *             KNOB_VALUES other than the tier's own (src/pipeline/renderer-comparison.ts benchVariants)
 *
 * An unknown or repeated option, an option without a value or a third positional argument is refused before any spec
 * is read, so a mistyped or incomplete --project never falls back to the default project.
 *
 * Each shot is rendered at 1.0, 1.2 and 1.4 s, or at a third, two thirds and the end of a shorter one (benchTimes:
 * always three different frames); the first frame of each shot is left out of the timing (shader compile). Each variant's stills are compared with the base stills of the same frame: PSNR on Rec. 709 luma
 * (src/engines/qc/noise.ts fidelity) and mean CIE76 ΔE (src/lib/media/colorcheck.ts imageDeltaE): the visual
 * contribution of the setting. Output: output/_bench/render/<run>/<variant>/ (the stills) and report.json (per
 * variant: the settings, median ms per frame, PSNR and ΔE to the base per still and on average, and the
 * reproducibility metadata of src/pipeline/bench-meta.ts with the load average). Prints the summary as JSON, as before.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseProductionSpec } from '../core/schema.js';
import { buildTimeline } from '../core/timeline.js';
import { paths, projectDir } from '../core/paths.js';
import { Logger } from '../core/logger.js';
import { readRgb } from '../lib/media/image.js';
import { imageDeltaE } from '../lib/media/colorcheck.js';
import { QUALITY } from '../engines/render/index.js';
import { qualityArg } from './command.js';
import { renderStills } from '../engines/render/host/index.js';
import { fidelity } from '../engines/qc/index.js';
import { benchMeta } from '../pipeline/bench-meta.js';
import { BENCH_TIMES, benchTimes, benchVariants } from '../pipeline/renderer-comparison.js';

const argv = process.argv.slice(2);
const USAGE = 'usage: bench-render [final|preview|high|draft] [S01,…] [--project <id>] [--shots S01,…] [--variants base,…]';
// An unknown, repeated or empty option or a stray argument is refused before any spec is read: a typo
// (`--projct x`) or a missing value (`--project` last) must never fall back to the default project, ARCHIVE 001.
const given = new Set<string>();
for (const [i, a] of argv.entries()) {
  if (!a.startsWith('--')) continue;
  const m = /^--(project|shots|variants)(?:=(.*))?$/.exec(a);
  if (!m) throw new Error(`unknown option ${a}; ${USAGE}`);
  const value = m[2] ?? argv[i + 1];
  if (!value || value.startsWith('--')) throw new Error(`--${m[1]} needs a value; ${USAGE}`);
  if (given.has(m[1])) throw new Error(`--${m[1]} is given twice; ${USAGE}`);
  given.add(m[1]);
}
const opt = (name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  if (i >= 0) return argv[i + 1];
  return argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
};
const positional = argv.filter((a, i) => !a.startsWith('--') && !/^--(project|shots|variants)$/.test(argv[i - 1] ?? ''));
if (positional.length > 2) throw new Error(`unexpected argument(s) ${positional.slice(2).join(' ')}; ${USAGE}`);
// an unknown name is refused with the message of --quality (qualityArg), before any spec is read
const q = qualityArg(positional[0] ?? 'final');
const project = opt('project') ?? 'archive-001-the-last-signal';
const shots = (opt('shots') ?? positional[1] ?? 'S01,S02,S04,S08').split(',');
const spec = parseProductionSpec(JSON.parse(fs.readFileSync(path.join(projectDir(project), 'project.json'), 'utf8')));
const all = benchVariants(QUALITY[q]);
const wanted = opt('variants')?.split(',') ?? Object.keys(all);
const unknownVariants = wanted.filter((v) => !all[v]);
if (unknownVariants.length) throw new Error(`unknown variant(s) ${unknownVariants.join(', ')}; this tier has ${Object.keys(all).join(', ')}`);
const timeline = buildTimeline(spec);
const times = Object.fromEntries(
  shots.map((id) => {
    const shot = timeline.shots.find((s) => s.id === id);
    if (!shot) throw new Error(`${project} has no shot ${id}`);
    return [id, benchTimes(id, shot.renderFrames, spec.format.fps)];
  }),
);
// the base is always rendered: every difference is measured against it
const variants = Object.fromEntries(['base', ...wanted.filter((v) => v !== 'base')].map((v) => [v, all[v]]));
const runId = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
const out = path.join(paths.output, '_bench', 'render', runId);
const meta = benchMeta(null);

const r2 = (x: number) => Math.round(x * 100) / 100;
const mean = (xs: number[]) => (xs.length ? r2(xs.reduce((a, b) => a + b, 0) / xs.length) : null);

const results: Record<string, number> = {};
const report: Record<string, unknown> = { kind: 'bench-render', runId, project, quality: q, shots, times, ...meta, variants: {} };
const baseStills: string[] = [];
for (const [name, quality] of Object.entries(variants)) {
  const lines: number[] = [];
  const log = new Logger('bench');
  const orig = log.info.bind(log);
  log.info = (msg: string, data?: Record<string, unknown>) => {
    if (msg === 'still' && typeof data?.ms === 'number') lines.push(data.ms);
    return orig(msg, data);
  };
  const files = await renderStills(
    spec,
    shots.flatMap((s) => times[s].map((time) => ({ shotId: s, time }))),
    quality,
    path.join(out, name),
    log,
  );
  const measured = lines.filter((_, i) => i % BENCH_TIMES.length !== 0).sort((a, b) => a - b);
  results[name] = measured[Math.floor(measured.length / 2)];
  if (name === 'base') baseStills.push(...files);
  // the setting's visual contribution: each still against the base still of the same frame (one decode at a time)
  const stills: Array<{ still: string; psnr?: number; deltaE?: number }> = [];
  for (const [i, f] of files.entries()) {
    if (name === 'base') {
      stills.push({ still: path.basename(f) });
      continue;
    }
    const a = await readRgb(baseStills[i], { alpha: 'drop' });
    const b = await readRgb(f, { alpha: 'drop' });
    stills.push({ still: path.basename(f), psnr: fidelity(b, a).psnr, deltaE: imageDeltaE(a, b).mean });
  }
  const psnr = stills.map((s) => s.psnr).filter((x): x is number => Number.isFinite(x));
  (report.variants as Record<string, unknown>)[name] = {
    settings: quality,
    medianMsPerFrame: results[name],
    msPerFrame: lines,
    ...(name === 'base' ? {} : { toBase: { psnrMean: mean(psnr), identicalStills: stills.filter((s) => s.psnr === Infinity).length, deltaEMean: mean(stills.map((s) => s.deltaE!)) } }),
    stills,
  };
}
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ quality: q, project, shots, medianMsPerFrame: results }, null, 1));
console.log(`report: ${path.relative(process.cwd(), path.join(out, 'report.json'))}`);
