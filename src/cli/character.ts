/**
 * Character system (internal Stage 2 Part I, global stage 3) — inspect a character specification without rendering
 * anything.
 *
 *   npx tsx src/cli/character.ts contract <project>                         the production contract of every cast member
 *                                                                          (Stage III Part VI, global stage 4): states,
 *                                                                          the shots that draw each, substitutions, refusals
 *   npx tsx src/cli/character.ts plan <project> [--shot S] [--run=<runId>]   the character plan QC recorded in a run
 *                                                                          (FAE_CHARACTER_DETAIL=validation), per shot
 *   npx tsx src/cli/character.ts check <spec.json> [prop@version:hold ...]   resolve, fingerprints, issues, gate
 *   npx tsx src/cli/character.ts legacy <character-id>                       a library character as a spec (JSON)
 *   npx tsx src/cli/character.ts props [handLength]                          the prop library and hold feasibility
 *   npx tsx src/cli/character.ts dress <body-dir> <appearance.json> [--force] experimental: dress a generated body
 *   npx tsx src/cli/character.ts grasp <object> <intent> [handLength]        experimental: solve a static grasp
 *   npx tsx src/cli/character.ts exchange <body-dir> [--out=<dir>]           format round trips (Blender, Three.js)
 *   npx tsx src/cli/character.ts benchmark <model> [--out=<dir>] [--quick] [--reference=<run>]   visual benchmark views + readiness
 *   npx tsx src/cli/character.ts quality <appearance-dir> [--out=<dir>] [--e2e=<e2e-report.json>] [--reference=<earlier run>] [--review=<review.json>]   7 distances × 6 lights, checks A–G
 *   npx tsx src/cli/character.ts e2e <run.json> [--out=<dir>] [--reference=<earlier benchmark>]   end-to-end run (14 steps)
 *   npx tsx src/cli/character.ts e2e-failures <spec.json>                   the controlled failure cases
 *   npx tsx src/cli/character.ts gltf <file.glb|file.gltf>                  read a glTF asset safely: summary, findings, sha256
 *   npx tsx src/cli/character.ts compare <appearance-dir> [--out=<dir>]     same views in Cycles and Three.js, measured side by side
 *   npx tsx src/cli/character.ts grasp-render [object...] [--out=<dir>]     resolved holds drawn in Cycles and Three.js
 *   npx tsx src/cli/character.ts storyboard <file> [--out=] [--repeat-of=] [--e2e=<e2e-report.json>]   storyboard dev test of a dressed e2e character
 *   npx tsx src/cli/character.ts artifacts [status|plan <key>...]           the persistent artefact index
 *
 * Exit code 1 when a spec has structural errors. Nothing here renders, writes or changes a production.
 */
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { characters, characterSystem, lookApprovalKey, readAppearanceFile } from '../engines/character/index.js';
import { generateBody, generationDir } from '../pipeline/body-generation.js';
import { dressBody } from '../pipeline/appearance.js';
import { runExchange } from '../pipeline/exchange.js';
import { runAppearanceCompare } from '../pipeline/appearance-compare.js';
import { runGraspRender } from '../pipeline/grasp-render.js';
import { runStoryboardTest } from '../pipeline/storyboard-test.js';
import { runVisualBenchmark } from '../pipeline/visual-benchmark.js';
import { runVisualQuality } from '../pipeline/visual-quality.js';
import { e2eFailureCases, runCharacterE2E } from '../pipeline/character-e2e.js';
import { Logger } from '../core/logger.js';
import { outDir, paths } from '../core/paths.js';
import { CHARACTER_INDEX, readIndex } from '../pipeline/artifact-index.js';
import { indexPlan, indexStatus } from '../core/generation/artifact-index.js';
import { loadSpec } from '../pipeline/production.js';
import { inspectCharacters } from '../pipeline/character-production.js';
import { contractTable, planTable, recordedDetailPlan } from '../pipeline/character-qc.js';

const { characterGate, fromLegacy, holdIssues, parseCharacterSpec, PROPS, REFERENCE_HAND, resolve, toLegacy, legacyIssues } = characterSystem;

const [cmd, ...rest] = process.argv.slice(2);

function check(file: string, holds: string[]) {
  const spec = parseCharacterSpec(JSON.parse(fs.readFileSync(file, 'utf8')));
  const a = resolve(spec);
  const p = a.body.proportions;
  console.log(`${a.identity.id}@${a.identity.version}  ${a.identity.name}`);
  console.log(`  fingerprints  identity ${a.fingerprints.identity}  appearance ${a.fingerprints.appearance}`);
  console.log(
    `  layers        ${Object.entries(a.fingerprints.layers)
      .map(([k, v]) => `${k} ${v.slice(0, 8)}`)
      .join('  ')}`,
  );
  console.log(`  body          ${p.foundation}, ${p.height} m, skeletal form ${a.body.skeletalForm} (${a.body.skeletalFormSource})`);
  console.log(`                shoulder ${p.heights.shoulder}  hip ${p.heights.hip}  knee ${p.heights.knee}  eye ${p.heights.eye}  hand ${p.segments.hand}  foot ${p.segments.foot}`);
  console.log(
    `  face          ${Object.entries(a.face)
      .map(([b, f]) => `${b} ${f}`)
      .join(', ')} (specified ${spec.head.face})`,
  );
  console.log(`  blocks        ${a.items.map((i) => i.ref + (i.socket ? `→${i.socket}` : '')).join(', ')}`);
  for (const [b, r] of Object.entries(a.build))
    console.log(`  ${b.padEnd(13)} ${r.support}${r.missing.length ? `; cannot build ${r.missing.join(', ')}` : ''}${r.notes.length ? `; ${r.notes.join('; ')}` : ''}`);
  for (const c of characterSystem.posture.postureChecks(p, { habitual: characterSystem.habitualPosture(spec) }))
    console.log(`  posture       ${c.severity === 'error' ? 'ERROR ' : ''}${c.posture}: ${c.message}`);
  for (const i of a.issues) console.log(`  ${i.severity.toUpperCase().padEnd(8)} [${i.area}] ${i.message}`);
  const legacy = legacyIssues(spec);
  console.log(
    `  legacy        ${legacy.length ? `not drawable by the existing builders: ${legacy.join('; ')}` : `drawable by the existing Three.js runtime as a CharacterDef${toLegacy(spec).cinematic ? ' and by the Blender costume system' : ''}`}`,
  );
  const gate = characterGate(a, { holds: holds.map((h) => ({ prop: h.split(':')[0], hold: h.split(':')[1] })) });
  console.log(`  gate          ${gate.verdict}: ${gate.summary}`);
  for (const r of gate.results) console.log(`    ${r.criterion.id.padEnd(4)} ${r.status.padEnd(13)} ${r.criterion.title}: ${r.evidence.join('; ')}`);
  process.exitCode = a.issues.some((i) => i.severity === 'error') ? 1 : 0;
}

/** `--name value` or `--name=value` */
const option = (args: readonly string[], name: string): string | undefined => {
  const i = args.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (i < 0) return undefined;
  return args[i].includes('=') ? args[i].slice(args[i].indexOf('=') + 1) : args[i + 1];
};

if (cmd === 'check' && rest[0]) check(rest[0], rest.slice(1));
else if (cmd === 'contract' && rest[0]) {
  // read only: the spec through the contract, as the render stage would prepare it (Cycles shots: those that ask for it)
  const record = inspectCharacters(loadSpec(rest[0]), { env: process.env }).record;
  for (const l of contractTable(record)) console.log(l);
  process.exitCode = record.refusals.length ? 1 : 0;
} else if (cmd === 'plan' && rest[0]) {
  const found = recordedDetailPlan(outDir(rest[0]).runs, option(rest, 'run'));
  if ('reason' in found) {
    console.error(found.reason);
    process.exitCode = 1;
  } else {
    console.log(`${rest[0]} run ${found.runId}`);
    for (const l of planTable(found.detail, option(rest, 'shot'))) console.log(l);
  }
} else if (cmd === 'describe' && rest[0]) describe(rest[0], rest.slice(1));
else if (cmd === 'generate' && rest[0]) {
  generate(rest[0], rest.slice(1)).catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
} else if (cmd === 'dress' && rest[0] && rest[1]) {
  dress(rest[0], rest[1], rest.slice(2)).catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
} else if (cmd === 'compare' && rest[0]) {
  runAppearanceCompare(rest[0], { outDir: rest.find((a) => a.startsWith('--out='))?.slice(6), log: new Logger('compare') })
    .then((r) => {
      for (const v of r.views) console.log(`${v.view.padEnd(11)} IoU ${v.iou}  mean |Δ| ${v.meanAbsAll} (${v.meanAbs.join('/')})  luminance three/cycles ${v.luminanceRatio}`);
      console.log(`cycles ${r.seconds.cycles} s, three ${r.seconds.three} s`);
    })
    .catch((e) => {
      console.error(e instanceof Error ? e.message : e);
      process.exit(1);
    });
} else if (cmd === 'grasp-render') {
  runGraspRender({ outDir: rest.find((a) => a.startsWith('--out='))?.slice(6), only: rest.filter((a) => !a.startsWith('--')), log: new Logger('grasp') })
    .then((r) => {
      for (const s of r.scenes) console.log(`${s.name.padEnd(30)} ${s.verdict.padEnd(11)} ${s.plan}  IoU ${s.views.map((v) => v.iou).join(' / ')}  Δ ${s.views.map((v) => v.meanAbsAll).join(' / ')}`);
      console.log(`Cycles ${r.seconds.cycles} s, Three.js ${r.seconds.three} s`);
    })
    .catch((e) => {
      console.error(e instanceof Error ? e.message : e);
      process.exit(1);
    });
} else if (cmd === 'storyboard' && rest[0]) {
  runStoryboardTest(rest[0], {
    outDir: rest.find((a) => a.startsWith('--out='))?.slice(6),
    repeatOf: rest.find((a) => a.startsWith('--repeat-of='))?.slice(12),
    e2eReport: rest.find((a) => a.startsWith('--e2e='))?.slice(6),
    log: new Logger('storyboard'),
  })
    .then((r) => {
      for (const f of r.frames)
        console.log(
          `${f.id} ${f.pose.padEnd(8)} ${f.framing.padEnd(9)} ${f.light.padEnd(6)} ${f.lens} mm  Cycles ${f.renderSeconds} s  mean |Δ| ${f.compare.meanAbsAll}  luminance three/cycles ${f.compare.luminanceRatio}`,
        );
      if (r.repeat)
        console.log(
          `repeat of ${r.repeat.of}: identical pixels ${r.repeat.identicalPixels.join(' ') || 'none'} (bytes too: ${r.repeat.identicalBytes.join(' ') || 'none'}); differing ${r.repeat.differing.map((d) => `${d.id} (max ${d.maxAbs}, mean ${d.meanAbs})`).join(' ') || 'none'}`,
        );
      console.log(`sheet ${r.sheet}; Cycles ${r.seconds.cycles} s, Three.js ${r.seconds.three} s`);
    })
    .catch((e) => {
      console.error(e instanceof Error ? e.message : e);
      process.exit(1);
    });
} else if (cmd === 'artifacts') {
  artifacts(rest);
} else if (cmd === 'gltf' && rest[0]) {
  const bytes = new Uint8Array(fs.readFileSync(rest[0]));
  const file = path.basename(rest[0]);
  let r: ReturnType<typeof characterSystem.gltfImport.readGltf>;
  try {
    r = characterSystem.gltfImport.readGltf(file, bytes);
  } catch (e) {
    // a reader exception is a malformed asset, not a crash: reported as an error finding, like any other refusal
    r = { findings: [{ file, severity: 'error', message: `the reader failed on this asset: ${e instanceof Error ? e.message : String(e)}` }] };
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  // external buffers and images the reader listed: they must exist next to the asset (fingerprinted with it)
  const external = (r.summary?.externalFiles ?? []).map((f) => {
    const p = path.join(path.dirname(rest[0]), f);
    if (!fs.existsSync(p)) return { file: f, missing: true };
    try {
      // only a regular file is read: a directory of that name has nothing to read, and the read of a FIFO or of a
      // device (a link to /dev/zero) does not end
      if (!fs.statSync(p).isFile()) return { file: f, unreadable: 'not a regular file' };
      return { file: f, sha256: createHash('sha256').update(fs.readFileSync(p)).digest('hex') };
    } catch (e) {
      // something this user may not read: a finding like a missing file, not a crash
      return { file: f, unreadable: (e as NodeJS.ErrnoException).code ?? (e instanceof Error ? e.message : String(e)) };
    }
  });
  for (const e of external) {
    if ('missing' in e) r.findings.push({ severity: 'error', file: e.file, message: 'referenced by the asset and missing next to it' });
    else if ('unreadable' in e) r.findings.push({ severity: 'error', file: e.file, message: `referenced by the asset and not readable as a file next to it (${e.unreadable})` });
  }
  const accepted = characterSystem.gltfImport.gltfAccepted(r);
  console.log(JSON.stringify({ reader: characterSystem.gltfImport.GLTF_READER_VERSION, sha256, accepted, external, ...r }, null, 2));
  process.exitCode = accepted ? 0 : 1;
} else if (cmd === 'exchange' && rest[0]) {
  const out = rest.find((a) => a.startsWith('--out='))?.split('=')[1];
  runExchange(rest[0], { outDir: out, log: new Logger('exchange') })
    .then((r) => {
      for (const v of r.verdicts) console.log(`${v.status.padEnd(26)} ${v.subject.padEnd(34)} ${v.aspect.padEnd(11)} ${v.evidence}`);
    })
    .catch((e) => {
      console.error(e instanceof Error ? e.message : e);
      process.exit(1);
    });
} else if (cmd === 'benchmark' && rest[0]) {
  const arg = (k: string) => rest.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
  runVisualBenchmark(rest[0], { outDir: arg('out') ?? path.join(path.dirname(rest[0]), 'benchmark'), quick: rest.includes('--quick'), reference: arg('reference'), log: new Logger('benchmark') })
    .then((r) => {
      console.log(`${r.shots.length} shots in ${r.seconds} s; sheet ${r.sheet}`);
      for (const [area, v] of Object.entries(r.readiness)) {
        console.log(`${area.padEnd(12)} ${v.status}`);
        for (const f of v.findings.filter((x) => x.severity !== 'info')) console.log(`  ${f.severity.padEnd(10)} ${f.object}: ${f.message}`);
      }
      for (const c of r.reference?.comparisons ?? [])
        if (c.verdict !== 'unchanged')
          console.log(`${c.verdict.padEnd(9)} ${c.name}${c.meanAbs !== undefined ? ` mean ${c.meanAbs} changed ${c.changedFraction}${c.region ? ` in ${c.region.join(',')}` : ''}` : ''}`);
      if (r.reference) console.log(`compared with ${r.reference.dir}: ${r.reference.comparisons.filter((c) => c.verdict === 'unchanged').length}/${r.reference.comparisons.length} unchanged`);
    })
    .catch((e) => {
      console.error(e instanceof Error ? e.message : e);
      process.exit(1);
    });
} else if (cmd === 'quality' && rest[0]) {
  const opt = (k: string) => rest.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
  runVisualQuality(rest[0], {
    outDir: opt('out'),
    samples: opt('samples') ? Number(opt('samples')) : undefined,
    distances: opt('distances')?.split(','),
    lights: opt('lights')?.split(','),
    pose: opt('pose') as 'stand' | 'present' | 'bind' | undefined,
    e2eReport: opt('e2e'),
    reference: opt('reference'),
    review: opt('review'),
    log: new Logger('quality'),
  })
    .then((r) => {
      console.log(`${r.character}: ${r.shots.length} shots, pose ${r.pose}, ${r.seconds} s, sheet ${r.sheet}`);
      for (const [d, s] of Object.entries(r.summary))
        console.log(`  ${d} ${characterSystem.visualQuality.DIMENSIONS[d as 'A'].padEnd(26)} ${s.checks} checks, ${s.flags} flagged, ${s.notMeasured} not measured`);
      for (const c of r.objective.filter((x) => x.status !== 'pass')) console.log(`  ${c.status.toUpperCase().padEnd(12)} ${c.id}: ${c.measured} (limit ${c.limit})`);
      for (const d of r.defects) console.log(`  defect ${d.id} [${d.severity}, ${d.status}] ${d.component}`);
      if (r.regression) console.log(`  regression: ${r.regression.filter((x) => x.verdict !== 'unchanged').length} of ${r.regression.length} shots changed`);
    })
    .catch((e) => {
      console.error(e instanceof Error ? e.message : e);
      process.exit(1);
    });
} else if (cmd === 'e2e' && rest[0]) {
  runCharacterE2E(rest[0], {
    outDir: rest.find((a) => a.startsWith('--out='))?.slice(6),
    reference: rest.find((a) => a.startsWith('--reference='))?.slice(12),
    log: new Logger('e2e'),
    index: rest.includes('--no-index') ? undefined : CHARACTER_INDEX,
  })
    .then((r) => {
      console.log(`${r.run.id} (${r.character.id}@${r.character.version}): ${r.verdict} in ${r.seconds} s`);
      for (const s of r.steps) {
        console.log(`${String(s.n).padStart(2)} ${s.step.padEnd(36)} ${s.status}`);
        for (const e of s.evidence) console.log(`     ${e}`);
      }
      if (r.gate) console.log(`gate ${r.gate.verdict}: ${r.gate.summary}`);
      if (r.verdict === 'fail') process.exitCode = 1;
    })
    .catch((e) => {
      console.error(e instanceof Error ? e.message : e);
      process.exit(1);
    });
} else if (cmd === 'e2e-failures' && rest[0]) {
  e2eFailureCases(rest[0])
    .then((cases) => {
      for (const c of cases) console.log(`${c.clear ? 'clear  ' : 'UNCLEAR'} ${c.case}: ${c.error}`);
      if (cases.some((c) => !c.clear)) process.exitCode = 1;
    })
    .catch((e) => {
      console.error(e instanceof Error ? e.message : e);
      process.exit(1);
    });
} else if (cmd === 'variant' && rest[0] && rest[1]) {
  const load = (f: string) => parseCharacterSpec(JSON.parse(fs.readFileSync(f, 'utf8')));
  const r = characterSystem.variantReport(load(rest[0]), load(rest[1]));
  console.log(`${r.variant} of ${r.base}: ${r.ok ? 'valid variant' : 'NOT a variant'}  variant fingerprint ${r.variantFingerprint}  layers ${r.changedLayers.join(', ') || 'none'}`);
  for (const c of r.changes) console.log(`  ${c.class.padEnd(8)} ${c.path}: ${JSON.stringify(c.before)} → ${JSON.stringify(c.after)}${c.class === 'variant' ? '' : `  (${c.reason})`}`);
  if (r.changedLayers.length) console.log(`  invalidates: ${characterSystem.invalidatedBy(r.changedLayers).join('; ') || 'nothing built'}`);
  if (!r.ok) process.exitCode = 1;
} else if ((cmd === 'history' || cmd === 'rollback') && rest[0]) {
  const spec = parseCharacterSpec(JSON.parse(fs.readFileSync(rest[0], 'utf8')));
  const file = path.join(paths.root, 'config', 'characters', 'history', `${spec.identity.id}.json`);
  let h: ReturnType<typeof characterSystem.emptyHistory> = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : characterSystem.emptyHistory(spec.identity.id);
  if (cmd === 'rollback') {
    if (!rest[1]) throw new Error('rollback <spec.json> <version> [--out=<file>]');
    const out = rest.find((a) => a.startsWith('--out='))?.slice(6) ?? rest[0];
    fs.writeFileSync(out, JSON.stringify(characterSystem.rollback(h, rest[1]), null, 2) + '\n');
    console.log(`${spec.identity.id}@${rest[1]} written to ${out}`);
  } else {
    if (rest.includes('--record')) {
      const note = rest.find((a) => a.startsWith('--note='))?.slice(7) ?? '';
      const r = characterSystem.recordVersion(h, spec, note, new Date().toISOString().slice(0, 10));
      h = r.history;
      if (r.recorded) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(h, null, 1) + '\n');
      }
      console.log(r.recorded ? `recorded ${spec.identity.id}@${spec.identity.version} in ${path.relative(process.cwd(), file)}` : 'already recorded (same content)');
    }
    for (const e of h.entries)
      console.log(`  ${e.version.padEnd(8)} ${e.recorded}  identity ${e.fingerprints.identity}  appearance ${e.fingerprints.appearance}  changed ${e.changedLayers.join(', ')}  ${e.note}`);
  }
} else if (cmd === 'grasp' && rest[0] && rest[1]) {
  graspCmd(rest[0], rest[1], Number(rest[2] ?? REFERENCE_HAND));
} else if (cmd === 'look-key' && rest[0] && rest[1]) {
  // the key a look approval is recorded under (D8): printed for the owner, who writes the approval
  const key = lookApprovalKey(JSON.parse(fs.readFileSync(path.resolve(rest[0]), 'utf8')), readAppearanceFile(rest[1]));
  console.log(JSON.stringify({ character: rest[0], appearance: rest[1], key }, null, 2));
} else if (cmd === 'legacy' && rest[0]) {
  const def = characters[rest[0]];
  if (!def) throw new Error(`unknown character ${rest[0]} (known: ${Object.keys(characters).join(', ')})`);
  console.log(JSON.stringify(fromLegacy(def), null, 2));
} else if (cmd === 'props') {
  const hand = Number(rest[0] ?? REFERENCE_HAND);
  for (const p of PROPS)
    for (const h of p.holds) {
      const issues = holdIssues(p, h.id, hand);
      console.log(
        `${`${p.id}@${p.version}`.padEnd(26)} ${h.id.padEnd(8)} ${Object.keys(h.sites).join('+').padEnd(4)} ${p.status.padEnd(9)} three.js ${h.build.threejs.padEnd(6)} cycles ${h.build.cycles.padEnd(6)} ${issues.length ? issues.map((i) => i.message).join('; ') : 'feasible'}`,
      );
    }
} else {
  console.error(
    'usage: character.ts check <spec.json> [prop@version:hold ...] | contract <project> | plan <project> [--shot S] [--run=<runId>] | describe <text> --id=<id> --seed=<n> [--out=<spec.json>] | generate <spec.json> [--out=<dir>] [--no-views] [--force] [--repeat] | dress <body-dir> <appearance.json> [--force] | exchange <body-dir> [--out=<dir>] | benchmark <body.blend|dressed.blend|.glb> [--out=<dir>] [--quick] [--reference=<earlier run>] | e2e <run.json> [--out=<dir>] [--reference=<earlier benchmark dir>] | quality <appearance-dir> [--out=<dir>] [--samples=<n>] [--distances=a,b] [--lights=a,b] [--pose=stand|present|bind] [--e2e=<e2e-report.json>] [--reference=<earlier run>] [--review=<review.json>] | e2e-failures <spec.json> | variant <base.json> <variant.json> | history <spec.json> [--record] [--note=<text>] | rollback <spec.json> <version> [--out=<file>] | grasp <object> <intent> [handLength] | look-key <spec.json> <appearance.json> | legacy <character-id> | props [handLength] | artifacts [status|plan <key>...] [--index=<file>] | grasp-render [object...] [--out=<dir>] | storyboard <storyboard.json> [--out=<dir>] [--repeat-of=<earlier run>] [--e2e=<e2e-report.json>]',
  );
  process.exitCode = 2;
}

/**
 * generate: build the body of a character spec in Blender (role `generation`), measure it, judge C1/C4/C10.
 * --repeat builds it a second time from scratch into <out>/repeat and requires the same geometry hash.
 */
async function generate(file: string, args: string[]) {
  const flag = (n: string) => args.find((a) => a === `--${n}` || a.startsWith(`--${n}=`));
  const out = flag('out')?.split('=')[1];
  const log = new Logger('character');
  const input = JSON.parse(fs.readFileSync(file, 'utf8'));
  const provider = flag('provider')?.split('=')[1];
  const r = await generateBody(input, { specFile: file, outDir: out, views: !flag('no-views'), force: !!flag('force'), log, provider, index: flag('no-index') ? undefined : CHARACTER_INDEX });
  const failed = [...r.c1.checks, ...(r.c4?.checks ?? []), ...(r.c10?.checks ?? [])].filter((c) => !c.pass);
  console.log(`${r.id}: request ${r.request.requestHash}, geometry ${r.result.geometryHash}, Blender ${r.blender.used}${r.cached ? ' (cached)' : ''}`);
  const c10 = r.c10 ? `, C10 ${r.c10.pass ? 'PASS' : 'FAIL'} (${r.c10.checks.length} checks)` : '';
  const c4 = r.c4 ? `, C4 ${r.c4.pass ? 'PASS' : 'FAIL'} (${r.c4.checks.length} checks)` : ', C4 not measured (no unproportioned reference)';
  console.log(`  C1 ${r.c1.pass ? 'PASS' : 'FAIL'} (${r.c1.checks.length} checks)${c4}${c10}`);
  for (const w of r.warnings) console.log(`  WARN ${w}`);
  for (const c of failed) console.log(`  FAIL ${c.id}: measured ${c.measured}${c.target !== undefined ? `, target ${c.target}` : ''} (limit ${c.limit})`);
  if (flag('repeat')) {
    const dir = path.join(out ?? generationDir(r.id, r.request.requestHash!), 'repeat');
    const again = await generateBody(input, { specFile: file, outDir: dir, views: false, force: true, log, provider });
    const same = again.result.geometryHash === r.result.geometryHash;
    console.log(`  repeat: geometry ${again.result.geometryHash} ${same ? '= identical' : '≠ DIFFERENT'}`);
    if (!same) process.exitCode = 1;
  }
  if (!r.c1.pass || r.c4?.pass === false || r.c10?.pass === false) process.exitCode = 1;
}

/**
 * describe: a body description → a character spec (schema 1.1.0, generator 1.1.0) whose body is the interpreter's
 * result (system/describe.ts). Prints what each phrase set, the defaults used and the words it did not know.
 */
function describe(text: string, args: string[]) {
  const val = (n: string) =>
    args
      .find((a) => a.startsWith(`--${n}=`))
      ?.split('=')
      .slice(1)
      .join('=');
  const id = val('id');
  const seed = Number(val('seed') ?? NaN);
  if (!id || !Number.isInteger(seed)) throw new Error('describe needs --id=<id> and --seed=<integer>');
  const r = characterSystem.interpretDescription(text);
  for (const m of r.matched) console.log(`  "${m.phrase}" → ${JSON.stringify(m.set)}`);
  if (r.defaults.length) console.log(`  defaults: ${r.defaults.join(', ')}`);
  if (r.unknown.length) console.log(`  not understood (ignored): ${r.unknown.join(' ')}`);
  if (r.errors.length) {
    for (const e of r.errors) console.error(`  ERROR ${e}`);
    process.exitCode = 1;
    return;
  }
  const spec = characterSystem.parseCharacterSpec({
    schema: '1.1.0',
    identity: { id, name: id, version: '0.1.0' },
    narrative: { role: 'Body benchmark', occupation: 'Anatomy benchmark', description: text },
    body: r.body,
    head: { face: 'visible', skin: { tone: '#b08a72' } },
    wardrobe: [{ component: 'outfit-civilian@1.0.0', colors: { primary: '#5d6670', secondary: '#3b4149', accent: '#9aa3ab', trousers: '#33373d', boots: '#1e2024' } }],
    generation: { seed, generator: '1.1.0' },
  });
  const issues = characterSystem.resolve(spec).issues.filter((i) => i.severity === 'error');
  for (const i of issues) console.error(`  ERROR ${i.area}: ${i.message}`);
  if (issues.length) process.exitCode = 1;
  const json = JSON.stringify(spec, null, 2) + '\n';
  const out = val('out');
  if (out) fs.writeFileSync(out, json);
  else process.stdout.write(json);
  console.log(`  interpreter ${r.interpreter}`);
}

/** dress: the experimental appearance stage on a generated body (docs/character-system/CLOTHING_FIT_SYSTEM.md). */
async function dress(bodyDir: string, file: string, args: string[]) {
  const spec = JSON.parse(fs.readFileSync(file, 'utf8'));
  const r = await dressBody(spec, bodyDir, { force: args.includes('--force'), log: new Logger('character'), index: args.includes('--no-index') ? undefined : CHARACTER_INDEX });
  console.log(`${r.id}: body ${r.body.geometryHash}, appearance ${r.fingerprint}, Blender ${r.blender}${r.cached ? ' (cached)' : ''}`);
  for (const f of r.assets.findings.filter((x) => x.severity !== 'info')) console.log(`  ${f.severity.toUpperCase()} ${f.file}: ${f.message}`);
  for (const c of r.checks.filter((x) => !x.pass)) console.log(`  FAIL ${c.id}: ${c.measured} (limit ${c.limit})`);
  console.log(`  ${r.checks.filter((c) => c.pass).length}/${r.checks.length} checks pass`);
  if (!r.pass) process.exitCode = 1;
}

/** grasp: solve one intent of a reference interaction object for reference hands of a given length. */
function graspCmd(objectId: string, intent: string, hand: number) {
  const { grasp, interaction } = characterSystem;
  const s = grasp.solveGrasp(interaction.interactionObject(objectId), intent, { hands: { L: grasp.referenceHand('L', hand), R: grasp.referenceHand('R', hand) } });
  console.log(`${s.object} ${s.intent}: ${s.verdict} ${s.plan.hands.map((h) => `${h.side}:${h.affordance}:${h.strategy}`).join(' + ')}`);
  for (const h of s.hands)
    for (const [d, r] of Object.entries(h.digits))
      console.log(
        `  ${h.side} ${d.padEnd(7)} joints ${r.joints.join('/')}  ${r.touching ? 'contact' : `gap ${(r.gap * 1000).toFixed(1)} mm`}${r.penetration ? `  pen ${(r.penetration * 1000).toFixed(1)} mm` : ''}`,
      );
  for (const r of s.rejected) console.log(`  rejected ${r.plan.hands.map((h) => `${h.side}:${h.affordance}:${h.strategy}`).join('+')}: ${r.reasons.join('; ')}`);
  if (s.verdict !== 'plausible') process.exitCode = 1;
}

/**
 * artifacts: the persistent artefact index (docs/ARTIFACT_INDEX.md). `status` (default) lists every entry with its
 * state against the generators in this checkout; `plan <key>...` what a change to those keys makes stale.
 */
function artifacts(args: string[]) {
  const file = args.find((a) => a.startsWith('--index='))?.slice(8) ?? CHARACTER_INDEX;
  const ix = readIndex(file);
  const pos = args.filter((a) => !a.startsWith('--'));
  if (pos[0] === 'plan') {
    const p = indexPlan(ix, pos.slice(1));
    console.log(`regenerate (dependencies first):\n${p.regenerate.map((k) => `  ${k}`).join('\n') || '  nothing'}`);
    console.log(`reuse: ${p.reuse.length} artefacts`);
    return;
  }
  const generators: Record<string, string> = {
    appearance: characterSystem.appearance.APPEARANCE_VERSION,
    grasp: characterSystem.grasp.GRASP_ENGINE_VERSION,
    ...Object.fromEntries(Object.entries(characterSystem.BODY_PROVIDERS).map(([id, p]) => [id, p.version])),
  };
  const st = indexStatus(ix, generators);
  const counts: Record<string, number> = {};
  for (const s of st) {
    counts[s.state] = (counts[s.state] ?? 0) + 1;
    console.log(`${s.state.padEnd(22)} ${s.key}${s.gates ? `  [${s.gates}]` : ''}`);
    for (const r of s.reasons) console.log(`${' '.repeat(23)}- ${r}`);
  }
  console.log(
    `${path.relative(process.cwd(), file)}: ${st.length} entries, ${ix.events.length} events; ${Object.entries(counts)
      .map(([k, v]) => `${k} ${v}`)
      .join(', ')}`,
  );
}
