/**
 * Tablet grip measurement in the Three.js runtime (docs/TABLET_GRIP.md): how the drawn hand meets the board in
 * testbed-tablet-grip S01–S04, for the procedural hand and for the cinematic identity model (--no-model: the former only).
 *
 *   npx tsx src/cli/grip.ts [--json out.json] [--no-model]
 *
 * Nothing on disk changes (the testbed spec is only read). Per shot and drawing it prints, at the middle frame, every
 * digit's gap to the board and its penetration (mm) with the board face it is nearest to, the elbow flexion range
 * and the screen orientation over the shot (src/engines/character/grip-measure.ts).
 *
 * Exit code 1 if a fitted grip (the spec names `grip`) breaks the contract: in either grip fingers 2–5 must touch
 * the board and no digit may enter it by more than TOLERANCE; `read` keeps the thumb clear of the board; `carry`
 * puts the thumb on the front face. The legacy grip (no `grip`) is measured, not gated: ARCHIVE 001–003 draw it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseProductionSpec } from '../core/schema.js';
import { Logger } from '../core/logger.js';
import { paths } from '../core/paths.js';
import { QUALITY } from '../engines/render/index.js';
import { RuntimeSession, buildPayload, ensureRuntimeBuilt } from '../engines/render/host/index.js';
import { DIGITS, gripVerdict, type GripSample } from '../engines/character/index.js';
import { shotModels, trialIdentityModels } from '../pipeline/identity-models.js';

/** Largest gap counted as touching, and largest penetration accepted (m). */
export const TOLERANCE = 0.003;

const log = new Logger('grip');
const json = process.argv.includes('--json') ? process.argv[process.argv.indexOf('--json') + 1] : undefined;
// the checkout's testbed, wherever the tool is started from
const spec = parseProductionSpec(JSON.parse(fs.readFileSync(path.join(paths.testbeds, 'testbed-tablet-grip', 'project.json'), 'utf8')));
const models = process.argv.includes('--no-model') ? {} : (await trialIdentityModels(spec, log, { wayOut: '`--no-model` measures the procedural hand only' })).models;
const drawings: Array<{ name: string; models?: Record<string, string> }> = [{ name: 'procedural' }];
if (Object.keys(models).length) drawings.push({ name: 'model', models });

interface Row {
  shot: string;
  drawing: string;
  cast: string;
  fit?: unknown;
  samples: GripSample[];
}
const rows: Row[] = [];
await ensureRuntimeBuilt(log);
const session = await RuntimeSession.open(QUALITY.draft, log);
try {
  for (const d of drawings)
    for (const shot of spec.shots) {
      await session.load(buildPayload(spec, shot, QUALITY.draft, d.models ? shotModels(spec, shot.id, d.models) : undefined, 'raw'));
      const n = Math.round(shot.duration * spec.format.fps);
      const frames = Array.from({ length: n }, (_, i) => i).filter((i) => i % 6 === 0 || i === Math.floor(n / 2));
      for (const [cast, r] of Object.entries(await session.grip(frames))) rows.push({ shot: shot.id, drawing: d.name, cast, fit: r.fit, samples: r.samples });
    }
} finally {
  await session.close();
}

const mm = (m: number) => (m * 1000).toFixed(1);
let failed = false;
console.log(`\ntablet grip, middle frame: digit gap / penetration (mm) and nearest board face; tolerance ${TOLERANCE * 1000} mm\n`);
for (const r of rows) {
  const mid = r.samples[Math.floor(r.samples.length / 2)];
  const v = gripVerdict(mid, TOLERANCE);
  const digits = DIGITS.map((dg) => {
    const c = mid.contacts[dg];
    return c ? `${dg} ${mm(c.gap)}/${mm(c.pen)} ${c.face}` : `${dg} -`;
  }).join(' · ');
  const flex = r.samples.map((s) => s.elbowFlexDeg);
  const avg = (k: 'screenUp' | 'screenInward') => (r.samples.reduce((a, s) => a + s[k], 0) / r.samples.length).toFixed(2);
  // the worst penetration over the whole shot, per digit
  const worstPen = Math.max(...r.samples.flatMap((s) => Object.values(s.contacts).map((c) => c.pen)));
  const problems: string[] = [];
  if (mid.fitted) {
    const fingers = ['index', 'middle', 'ring', 'little'] as const;
    const loose = fingers.filter((f) => !v.touching.includes(f));
    if (loose.length) problems.push(`not touching: ${loose.join(', ')}`);
    if (worstPen > TOLERANCE) problems.push(`penetration ${mm(worstPen)} mm`);
    if (mid.grip === 'read' && v.touching.includes('thumb')) problems.push('thumb touches (read keeps it free)');
    if (mid.grip === 'carry' && !v.thumbOnFront) problems.push('thumb not on the front face');
  }
  failed ||= problems.length > 0;
  console.log(
    `${r.shot} ${r.drawing.padEnd(10)} ${mid.grip.padEnd(5)} ${mid.fitted ? 'fitted' : 'legacy'}  ${digits}\n` +
      `    elbow ${Math.min(...flex)}–${Math.max(...flex)}°, screen·up ${avg('screenUp')}, screen·inward ${avg('screenInward')}, worst penetration ${mm(worstPen)} mm` +
      (problems.length ? `  FAIL ${problems.join('; ')}` : mid.fitted ? '  ok' : ''),
  );
}
if (json) fs.writeFileSync(json, JSON.stringify({ tolerance: TOLERANCE, rows }, null, 2));
process.exit(failed ? 1 : 0);
