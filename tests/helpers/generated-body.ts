/**
 * Generated bodies without Blender: a body on disk as a finished generation leaves it (`writeGeneratedBody`), and a
 * stand-in Blender that answers the two scripts a production starts before its shots (`standInGenerator`): the body
 * generator (body_gen.py) and the identity model build (identity_asset.py).
 */
import fs from 'node:fs';
import path from 'node:path';
import { generatedBodyRef, type GeneratedBodyRef } from '../../src/engines/character/index.js';
import { blenderForRole } from '../../src/engines/cycles/index.js';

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
 * result whose measurements are the request's targets and body.blend; or a model, which is two legs with a guard on each
 * shin, and the committed measurements of the character), and then, while <bin>/pause exists, waits up to 20 s before it
 * ends.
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
  fs.writeFileSync(path.join(dir, 'model.glb'), legs());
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
function legs() {
  const nodes = [];
  for (const [side, x] of [['L', 0.1], ['R', -0.1]]) {
    const i = nodes.length;
    nodes.push({ name: 'upperleg01.' + side, translation: [x, 0.9, 0], children: [i + 1] }, { name: 'lowerleg01.' + side, translation: [0, -0.4, 0], children: [i + 2, i + 3] },
      { name: 'foot.' + side, translation: [0, -0.4, 0] }, { name: 'guard.' + side, mesh: 0 });
  }
  const bin = Buffer.from(new Float32Array([-0.03, 0.05, 0.05, 0.03, 0.05, 0.05, 0, -0.05, 0.06]).buffer);
  const text = JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 4] }], nodes, meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [-0.03, -0.05, 0.05], max: [0.03, 0.05, 0.06] }],
    bufferViews: [{ buffer: 0, byteLength: bin.length }], buffers: [{ byteLength: bin.length }] });
  const json = Buffer.from(text.padEnd(Math.ceil(text.length / 4) * 4));
  const u32 = (...v) => Buffer.from(new Uint32Array(v).buffer);
  return Buffer.concat([u32(0x46546c67, 2, 28 + json.length + bin.length, json.length, 0x4e4f534a), json, u32(bin.length, 0x004e4942), bin]);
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
