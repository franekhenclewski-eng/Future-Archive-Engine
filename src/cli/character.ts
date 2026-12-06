/**
 * Character system (Stage 2, Part I) — inspect a character specification without rendering anything.
 *
 *   npx tsx src/cli/character.ts check <spec.json> [prop@version:hold ...]   resolve, fingerprints, issues, gate
 *   npx tsx src/cli/character.ts legacy <character-id>                       a library character as a spec (JSON)
 *   npx tsx src/cli/character.ts props [handLength]                          the prop library and hold feasibility
 *
 * Exit code 1 when a spec has structural errors. Nothing here renders, writes or changes a production.
 */
import fs from 'node:fs';
import path from 'node:path';
import { characters, characterSystem } from '../engines/character/index.js';
import { generateBody, generationDir } from '../pipeline/body-generation.js';
import { Logger } from '../core/logger.js';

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

if (cmd === 'check' && rest[0]) check(rest[0], rest.slice(1));
else if (cmd === 'describe' && rest[0]) describe(rest[0], rest.slice(1));
else if (cmd === 'generate' && rest[0]) {
  generate(rest[0], rest.slice(1)).catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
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
    'usage: character.ts check <spec.json> [prop@version:hold ...] | describe <text> --id=<id> --seed=<n> [--out=<spec.json>] | generate <spec.json> [--out=<dir>] [--no-views] [--force] [--repeat] | legacy <character-id> | props [handLength]',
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
  const r = await generateBody(input, { specFile: file, outDir: out, views: !flag('no-views'), force: !!flag('force'), log, provider });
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
