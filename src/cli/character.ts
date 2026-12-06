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
import { characters, characterSystem } from '../engines/character/index.js';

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
else if (cmd === 'legacy' && rest[0]) {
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
  console.error('usage: character.ts check <spec.json> [prop@version:hold ...] | legacy <character-id> | props [handLength]');
  process.exitCode = 2;
}
