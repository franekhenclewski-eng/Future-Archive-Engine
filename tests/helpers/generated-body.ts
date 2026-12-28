/**
 * Generated bodies without Blender: a body on disk as a finished generation leaves it (`writeGeneratedBody`), and a
 * stand-in Blender that answers the two scripts a production starts before its shots (`standInGenerator`): the body
 * generator (body_gen.py) and the identity model build (identity_asset.py).
 */
import fs from 'node:fs';
import path from 'node:path';
import { generatedBodyRef, type GeneratedBodyRef } from '../../src/engines/character/index.js';
import { blenderForRole } from '../../src/engines/cycles/index.js';
import { skinnedGlb, skinnedModel } from './skinned-rig.js';

/**
 * The generated body of `spec` as a finished generation of the current request, sources and assets leaves it in the
 * output directory: result.json with its two keys, `report`, and, unless `blend` is false, body.blend.
 */
export function writeGeneratedBody(spec: string, report: object, o: { blend?: boolean; blender?: string } = {}): GeneratedBodyRef {
  const ref = generatedBodyRef(spec);
  fs.mkdirSync(ref.dir, { recursive: true });
  const write = (name: string, text: string) => fs.writeFileSync(path.join(ref.dir, name), text);
  write('result.json', JSON.stringify({ requestHash: ref.requestHash, generatorVersion: ref.generator.split('@')[1], blender: o.blender ?? blenderForRole('generation').version }));
  write('source.key', `${ref.sourceKey}\n`);
  write('assets.key', `${ref.assetsKey}\n`);
  write('report.json', JSON.stringify(report));
  if (o.blend ?? true) write('body.blend', 'blend placeholder');
  return ref;
}

/**
 * `--version` prints a version. A run appends `<script> <pid>` to <bin>/runs.log, writes what the script leaves (a
 * result whose measurements are the request's targets and body.blend; or a model, <bin>/model.glb, which is the skinned rig
 * of tests/helpers/skinned-rig.ts, and the committed measurements of the character), and then, while <bin>/pause exists,
 * waits up to 20 s before it ends.
 */
const STAND_IN = `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const a = process.argv.slice(2);
if (a[0] === '--version') { console.log('Blender 9.9.9'); process.exit(0); }
const script = path.basename(a[a.indexOf('--python') + 1]);
const args = a.slice(a.indexOf('--') + 1);
fs.appendFileSync(path.join(__dirname, 'runs.log'), script + ' ' + process.pid + '\\n');
if (script === 'identity_asset.py') {
  const [id, dir, record] = args;
  const { characters } = JSON.parse(fs.readFileSync(path.join(path.dirname(a[a.indexOf('--python') + 1]), '../../character/measurements.json'), 'utf8'));
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'model.glb'), path.join(dir, 'model.glb'));
  fs.writeFileSync(path.join(dir, 'measurements.json'), JSON.stringify({ identityHash: record ? JSON.parse(fs.readFileSync(record, 'utf8')).identityHash : characters[id].identityHash,
    blender: '9.9.9', referencePose: 'P0: stand-in', measurements: characters[id].metres }));
} else {
  const [reqFile, dir] = args;
  const r = JSON.parse(fs.readFileSync(reqFile, 'utf8'));
  const p = r.proportions, side = (s) => ({ ...p.sides[s] });
  const measurements = { stature: r.height, eyeHeight: p.heights.eye, shoulderHeight: p.heights.shoulder, hipHeight: p.heights.hip,
    kneeHeight: p.heights.knee, ankleHeight: p.heights.ankle, footLength: p.sides.L.foot, sides: { L: side('L'), R: side('R') },
    feet: { L: { footLength: p.sides.L.foot }, R: { footLength: p.sides.R.foot } } };
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ id: r.id, requestHash: r.requestHash, generatorVersion: r.providerVersion,
    blender: '9.9.9', geometryHash: 'stand-in', measurements, integrity: {}, files: { views: {} } }));
  fs.writeFileSync(path.join(dir, 'body.blend'), 'stand-in');
}
console.log('FAE_WRITTEN');
const until = Date.now() + 20000;
(function wait() { if (fs.existsSync(path.join(__dirname, 'pause')) && Date.now() < until) setTimeout(wait, 50); })();
`;

export interface StandInGenerator {
  bin: string;
  /** the scripts started so far, with their process ids */
  runs(): Array<{ script: string; pid: number }>;
  /** how many of them generated a body */
  generations(): number;
  /** whether a run waits after it wrote its files (up to 20 s) */
  pause(on: boolean): void;
}

export function standInGenerator(dir: string): StandInGenerator {
  fs.mkdirSync(dir, { recursive: true });
  const bin = path.join(dir, 'blender');
  fs.writeFileSync(bin, STAND_IN, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'model.glb'), skinnedGlb(skinnedModel()));
  const log = path.join(dir, 'runs.log');
  const runs = () =>
    fs.existsSync(log)
      ? fs
          .readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .map((l) => ({ script: l.split(' ')[0]!, pid: Number(l.split(' ')[1]) }))
      : [];
  return {
    bin,
    runs,
    generations: () => runs().filter((r) => r.script !== 'identity_asset.py').length,
    pause: (on) => (on ? fs.writeFileSync(path.join(dir, 'pause'), '') : fs.rmSync(path.join(dir, 'pause'), { force: true })),
  };
}
